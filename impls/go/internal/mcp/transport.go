// Package mcp 通过 stdio 或 Streamable HTTP 调用 JSON-RPC 工具。
package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gcode/internal/core"
)

const maxResponse = 4 << 20

var client = http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type object = map[string]any
type connection struct {
	mu                        sync.Mutex
	id                        int
	url, session              string
	cmd                       *exec.Cmd
	stop                      context.CancelFunc
	broken                    atomic.Bool
	cwd                       string
	in                        io.WriteCloser
	lines                     *bufio.Scanner
	tools, resources, prompts []object
}

func field(o object, k string) string { s, _ := o[k].(string); return s }
func records(value any) []object {
	v, _ := value.([]any)
	out := make([]object, 0, len(v))
	for _, item := range v {
		if o, ok := item.(object); ok {
			out = append(out, o)
		}
	}
	return out
}
func stringList(value any) []string {
	arr, _ := value.([]any)
	out := make([]string, 0, len(arr))
	for _, arg := range arr {
		if s, ok := arg.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// 明确传给服务器的环境变量优先，不继承模型凭证。
func command(server object, cwd string) (conn *connection, err error) {
	ctx, cancel := context.WithCancel(context.Background())
	defer func() {
		if err != nil {
			cancel()
		}
	}()
	cmd := exec.CommandContext(ctx, field(server, "command"), stringList(server["args"])...)
	core.PrepareCommand(cmd)
	cmd.Dir = cwd
	for _, k := range []string{"PATH", "SystemRoot", "WINDIR", "HOME", "USERPROFILE", "TMP", "TEMP", "TMPDIR", "LANG", "APPDATA", "LOCALAPPDATA", "PATHEXT", "COMSPEC"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	env, _ := server["env"].(object)
	for k, v := range env {
		if s, ok := v.(string); ok {
			cmd.Env = append(cmd.Env, k+"="+s)
		}
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		_ = in.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("MCP 服务器无法启动：%w", err)
	}
	lines := bufio.NewScanner(out)
	lines.Buffer(nil, maxResponse)
	return &connection{cmd: cmd, stop: cancel, cwd: cwd, in: in, lines: lines}, nil
}

func (c *connection) close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cmd != nil {
		c.stop()
		_ = c.in.Close()
		_ = c.cmd.Wait()
	} else if c.session != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.url, nil)
		if err == nil {
			req.Header.Set("Mcp-Session-Id", c.session)
			if res, err := client.Do(req); err == nil {
				_ = res.Body.Close()
			}
		}
	}
}

func (c *connection) request(parent context.Context, method string, params object, timeout time.Duration) (object, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	req := object{"jsonrpc": "2.0", "method": method, "params": params}
	notify := method == "notifications/initialized"
	if !notify {
		c.id++
		req["id"] = c.id
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	var reply object
	if c.cmd != nil {
		// 读写均可被取消，进程的 stdin 堵塞也不会留下无人接收的请求。
		stop := context.AfterFunc(ctx, c.stop)
		defer stop()
		_, err = c.in.Write(append(payload, '\n'))
		if err == nil && !notify {
			reply, err = c.readReply(c.lines, false)
		}
		if err != nil {
			c.broken.Store(true)
		}
	} else {
		reply, err = c.post(ctx, payload, notify)
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, fmt.Errorf("MCP 请求超时（%d 秒）：%s", int(timeout.Seconds()), method)
	}
	if err != nil {
		return nil, err
	}
	if failure, ok := reply["error"].(object); ok {
		msg := field(failure, "message")
		if msg == "" {
			msg = "MCP 请求被服务器拒绝"
		}
		return nil, errors.New(msg)
	}
	result, _ := reply["result"].(object)
	return result, nil
}

func (c *connection) readReply(lines *bufio.Scanner, sse bool) (object, error) {
	var data []byte
	for lines.Scan() {
		line := lines.Bytes()
		if sse {
			if rest, ok := bytes.CutPrefix(line, []byte("data:")); ok {
				data = append(data, bytes.TrimSpace(rest)...)
				data = append(data, '\n')
				if len(data) > maxResponse {
					return nil, errors.New("MCP 响应过大")
				}
				continue
			}
			if len(line) > 0 {
				continue
			}
			line = data
			data = nil
		}
		var message object
		if json.Unmarshal(line, &message) == nil && message["id"] == float64(c.id) {
			return message, nil
		}
	}
	if err := lines.Err(); err != nil {
		return nil, err
	}
	return nil, errors.New("MCP 服务器未返回请求结果")
}

func (c *connection) post(ctx context.Context, payload []byte, notify bool) (object, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if c.session != "" {
		req.Header.Set("Mcp-Session-Id", c.session)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("MCP 服务器无法连接")
	}
	defer res.Body.Close()
	if sid := res.Header.Get("Mcp-Session-Id"); sid != "" {
		c.session = sid
	}
	if notify {
		return nil, nil
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d：%s", res.StatusCode, http.StatusText(res.StatusCode))
	}
	if strings.Contains(res.Header.Get("Content-Type"), "text/event-stream") {
		lines := bufio.NewScanner(res.Body)
		lines.Buffer(nil, maxResponse)
		return c.readReply(lines, true)
	}
	var reply object
	if err := json.NewDecoder(io.LimitReader(res.Body, maxResponse)).Decode(&reply); err != nil {
		return nil, err
	}
	if reply["id"] != float64(c.id) {
		return nil, errors.New("MCP 响应标识不匹配")
	}
	return reply, nil
}

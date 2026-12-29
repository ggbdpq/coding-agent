package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func fakeReply(b []byte) ([]byte, string) {
	var req map[string]any
	_ = json.Unmarshal(b, &req)
	method, _ := req["method"].(string)
	data := map[string]any{
		"tools/list":     map[string]any{"tools": []map[string]any{{"name": "probe"}}},
		"resources/list": map[string]any{"resources": []map[string]any{{"name": "item", "uri": "local://test"}}},
		"prompts/list":   map[string]any{"prompts": []map[string]any{{"name": "hint"}}},
		"resources/read": map[string]any{"contents": []map[string]any{{"text": "resource!"}}},
		"tools/call":     map[string]any{"content": []map[string]any{{"text": "完成"}}},
		"prompts/get":    map[string]any{"messages": []map[string]any{{"content": map[string]any{"text": "hint!"}}}},
	}
	out, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": req["id"], "result": data[method]})
	return out, method
}

func TestMCPChild(t *testing.T) {
	if os.Getenv("GCODE_MCP_TEST") != "child" {
		return
	}
	if os.Getenv("GCODE_API_KEY") != "" {
		os.Exit(1)
	}
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		out, method := fakeReply(sc.Bytes())
		if method != "notifications/initialized" {
			fmt.Println(string(out))
		}
	}
	os.Exit(0)
}
func TestTransportsAndTrust(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GCODE_API_KEY", "private-fixture")
	deleted := make(chan bool, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			deleted <- true
			return
		}
		var raw json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
			t.Error(err)
			return
		}
		out, method := fakeReply(raw)
		if method == "initialize" {
			w.Header().Set("Mcp-Session-Id", "abc")
		} else if r.Header.Get("Mcp-Session-Id") != "abc" {
			t.Error("session lost")
		}
		if method == "notifications/initialized" {
			w.WriteHeader(202)
			return
		}
		if method == "tools/call" {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "data: {\"id\":-5}\n\ndata: %s\n\n", out)
			return
		}
		_, _ = w.Write(out)
	}))
	defer srv.Close()
	for _, url := range []string{"", srv.URL} {
		var m Manager
		config := map[string]any{"id": "a", "name": "tester", "enabled": true, "url": url, "command": exe, "args": []any{"-test.run=^TestMCPChild$"}, "env": map[string]any{"GCODE_MCP_TEST": "child"}, "trustedTools": []any{"probe"}}
		servers := []map[string]any{config}
		result, err := m.Test(t.Context(), config, t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if result["resources"] != 1 || result["prompts"] != 1 || !strings.Contains(m.Prompt(servers), "local://test") {
			t.Fatalf("capabilities %v", result)
		}
		tools := m.Tools(servers)
		if len(tools) != 3 {
			t.Fatalf("tools %v", tools)
		}
		for i, expected := range []string{"完成", "resource!", "hint!"} {
			tool := tools[i]
			if !tool.NeedsPermission || (tool.SkipPermission != nil && tool.SkipPermission(nil, nil)) != (i == 0) {
				t.Fatalf("trust %v", tool.Name)
			}
			if got := tool.Run(t.Context(), map[string]any{}); got != expected {
				t.Fatalf("%s: %s", tool.Name, got)
			}
		}
		m.Close()
		if len(m.Tools(servers)) != 0 {
			t.Fatal("still connected")
		}
	}
	select {
	case <-deleted:
	case <-time.After(2 * time.Second):
		t.Fatal("no DELETE")
	}
}
func TestMCPAbort(t *testing.T) {
	var m Manager
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := m.Test(ctx, map[string]any{"id": "a", "url": "http://127.0.0.1:1"}, t.TempDir()); err == nil {
		t.Fatal("expected cancellation")
	}
}

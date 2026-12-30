// Web 只负责桌面协议。所有会改变当前会话的请求在读完 JSON 后再持锁判断，
// 模型执行在锁外进行，快照只使用已发布的会话投影。
package shell

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

type webServer struct {
	mu                              sync.Mutex
	ctx                             context.Context
	shutdown                        context.CancelFunc
	prefix                          string
	app                             *kernel.App
	config                          map[string]any
	extra                           webExtras
	inFlight                        atomic.Int32
	busy, prepared, picker          bool
	abort                           context.CancelFunc
	status, sessionID, storageError string
	seq                             int64
	turnID                          any
	clients                         map[chan []byte]bool
	history                         map[string]*webHistory
	archivedSessions                sessionFlag
	pinnedSessions                  sessionFlag
	pending                         map[string]webApproval
	owner, queued, receipt          map[string]any
	seen                            map[string]bool
	yolo, plan                      bool
}

type webApproval struct {
	request map[string]any
	answer  chan core.PermissionDecision
}

func webID() string {
	var b [12]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func Web() *kernel.ShellDef {
	return &kernel.ShellDef{Name: "web", Start: func(app *kernel.App) error {
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
		defer cancel()
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			return err
		}
		defer listener.Close()
		s := newWebServer(ctx, app)
		s.shutdown = cancel
		defer s.extra.mcp.Close()
		server := &http.Server{Handler: s, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10}
		go func() { <-ctx.Done(); server.Close() }()
		fmt.Printf("http://%s%s\n", listener.Addr(), s.prefix)
		err = server.Serve(listener)
		if err == http.ErrServerClosed {
			return nil
		}
		return err
	}}
}

func newWebServer(ctx context.Context, app *kernel.App) *webServer {
	s := &webServer{ctx: ctx, app: app, prefix: "/t/" + webID() + "/", config: map[string]any{},
		clients: map[chan []byte]bool{}, pending: map[string]webApproval{}, history: map[string]*webHistory{}}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadSettings()
	s.readHistories()
	s.titles()

	if app.Config.Desktop {
		s.archivedSessions = s.readSessionFlag(archiveField)
		s.pinnedSessions = s.readSessionFlag(pinField)
	}

	app.Store = &webStore{server: s, SessionStoreLike: app.Store}
	if err := s.activate(s.recent(app.Config.Workspace)); err != nil {
		s.storageError = "会话恢复失败，请检查数据目录"
		s.activateEmpty()
	}
	s.initExtras()
	return s
}

var localHost = regexp.MustCompile("^(127[.]0[.]0[.]1|localhost)(:[0-9]+)?$")

func webError(status int, message string) (int, any) { return status, map[string]any{"error": message} }
func webOK() (int, any)                              { return 200, map[string]any{"ok": true} }
func (s *webServer) changed() (int, any) {
	state := s.snapshot()
	s.sendState()
	return 200, map[string]any{"ok": true, "state": state}
}
func webText(body map[string]any, k string) string { v, _ := body[k].(string); return v }

func (s *webServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !localHost.MatchString(strings.ToLower(r.Host)) || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "http://"+r.Host) {
		http.Error(w, "forbidden", 403)
		return
	}
	if !strings.HasPrefix(r.URL.Path, s.prefix) {
		http.NotFound(w, r)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, s.prefix)
	if r.Method == "GET" && path == "events" {
		s.events(w, r)
		return
	}
	s.inFlight.Add(1)
	defer s.inFlight.Add(-1)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	body := map[string]any{}
	if r.Method == "POST" {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil || !utf8.Valid(data) || json.Unmarshal(data, &body) != nil || body == nil {
			w.WriteHeader(400)
			io.WriteString(w, "{\"error\":\"请求须为 JSON 对象\"}")
			return
		}
	} else if r.Method == "GET" {
		for k, v := range r.URL.Query() {
			body[k] = v[0]
		}
	}
	status, out := func() (int, []byte) {
		s.mu.Lock()
		defer s.mu.Unlock()
		status, value := s.route(r.Method, path, body)
		data, err := json.Marshal(value)
		if err != nil {
			return 500, []byte("{}")
		}
		return status, data
	}()
	w.WriteHeader(status)
	w.Write(out)
}

func (s *webServer) route(method, path string, body map[string]any) (int, any) {
	if method == "POST" {
		if s.app.Config.Desktop && (path == "runtime/prepare" || path == "runtime/cancel") {
			if path == "runtime/prepare" && (s.inFlight.Load() > 1 || s.prepared || s.busy || s.picker || s.queued != nil || len(s.pending) > 0 || s.automationRunning()) {
				return webError(409, "仍有任务或请求正在处理")
			}
			s.prepared = path == "runtime/prepare"
			return webOK()
		}
		if s.prepared {
			return webError(409, "正在切换后端")
		}
	}
	switch method + " " + path {
	case "GET ", "GET state":
		return 200, s.snapshot()
	case "GET usage", "POST sessions/search":
		return s.search(path, body)
	case "POST send", "POST queue", "POST queue/cancel", "POST permission", "POST abort":
		return s.control(path, body)
	case "POST config", "POST workspace", "POST projects/archive", "POST projects/remove", "POST workspace/pick", "POST session/select", "POST session/new", "POST session/rename", "POST session/archive", "POST session/pin", "POST yolo", "POST command":
		if s.busy || s.automationRunning() {
			return webError(409, "任务运行期间不能执行此操作")
		}
		return s.manage(path, body)
	case "GET memory", "POST memory", "POST memory/clear":
		return s.memory(method, path, body)
	}
	if status, value := s.extraRoute(method, path, body); status != 0 {
		return status, value
	}
	return webError(404, "not found")
}

// 订阅与 hello 快照同锁，防止首包与首个增量之间丢事件。慢消费者重新握手获取快照。
func (s *webServer) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	ch := make(chan []byte, 256)
	s.mu.Lock()
	s.clients[ch] = true
	hello, _ := json.Marshal(map[string]any{"type": "hello", "model": s.app.Config.Model, "yolo": s.yolo, "version": kernel.Version, "state": s.snapshot()})
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.clients, ch); s.mu.Unlock() }()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	controller := http.NewResponseController(w)
	write := func(data []byte) bool {
		controller.SetWriteDeadline(time.Now().Add(30 * time.Second))
		var err error
		if data == nil {
			_, err = io.WriteString(w, ": heartbeat\n\n")
		} else {
			_, err = fmt.Fprintf(w, "data: %s\n\n", data)
		}
		return err == nil && controller.Flush() == nil
	}
	if !write(hello) {
		return
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			if !write(nil) {
				return
			}
		case data, ok := <-ch:
			if !ok || !write(data) {
				return
			}
		}
	}
}

func (s *webServer) broadcast(packet map[string]any) {
	if len(s.clients) == 0 {
		return
	}
	data, err := json.Marshal(packet)
	if err != nil {
		return
	}
	for ch := range s.clients {
		select {
		case ch <- data:
		default:
			delete(s.clients, ch)
			close(ch)
		}
	}
}
func (s *webServer) sendState() {
	s.seq++
	if len(s.clients) > 0 {
		s.broadcast(map[string]any{"type": "state", "seq": s.seq, "state": s.snapshot()})
	}
}
func (s *webServer) global(e map[string]any) { s.seq++; e["seq"] = s.seq; s.broadcast(e) }
func (s *webServer) event(e map[string]any) {
	e["sessionId"] = s.sessionID
	s.seq++
	e["seq"] = s.seq
	if e["type"] != "error" && e["type"] != "aborted" {
		h := s.current()
		h.add(e)
		if e["type"] == "tool_result" && e["name"] == "task" {
			e["sessionUsage"] = h.usage()
		}
		s.record(h, map[string]any{"type": "activity", "event": e})
	}
	s.broadcast(e)
}

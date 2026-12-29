package shell

import (
	"crypto/rand"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"

	"gcode/internal/kernel"
	"gcode/internal/mcp"
)

type extraMap = map[string]any

type webExtras struct {
	mcp           mcp.Manager
	journal       []kernel.Change
	journalError  string
	automation    *runningAutomation
	diskModel     extraMap
	invalidConfig bool
}

func extraID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func trimmed(body extraMap, k string) string { return strings.TrimSpace(webText(body, k)) }
func stringLength(s string) int              { return len(utf16.Encode([]rune(s))) }
func extraList(data any) []extraMap {
	entries, _ := data.([]any)
	out := make([]extraMap, 0, len(entries))
	for _, e := range entries {
		if m, ok := e.(extraMap); ok {
			out = append(out, m)
		}
	}
	return out
}
func extraIndex(entries []extraMap, id string) int {
	for i, e := range entries {
		if id != "" && e["id"] == id {
			return i
		}
	}
	return -1
}
func extraArray(items []extraMap) []any {
	out := make([]any, len(items))
	for i, x := range items {
		out[i] = x
	}
	return out
}

func (s *webServer) extraFailure(code int, err error) (int, any) {
	msg := s.safe(err.Error())
	scrub := func(key string) {
		if key != "" {
			msg = strings.ReplaceAll(msg, key, "***")
		}
	}
	for _, server := range mcpServers(s.config) {
		env, _ := server["env"].(extraMap)
		for key := range env {
			scrub(webText(env, key))
		}
	}
	return webError(code, fmt.Sprintf("%.400s", msg))
}

func (s *webServer) extraUpdated(fields extraMap) (int, any) {
	s.sendState()
	result := extraMap{"ok": true, "state": s.snapshot()}
	maps.Copy(result, fields)
	return 200, result
}

func (s *webServer) extraSave(patch, fields extraMap) (int, any) {
	if err := s.save(patch); err != nil {
		return s.extraFailure(500, err)
	}
	return s.extraUpdated(fields)
}

func (s *webServer) initExtras() {
	dir := filepath.Join(s.app.Config.GocodeDir, "automations")
	_ = os.MkdirAll(dir, 0700)
	for _, task := range automationList(dir) {
		if task.Status == "running" {
			task.Status = "interrupted"
			_ = saveAutomation(dir, task)
		}
	}
	servers, cwd := mcpServers(s.config), s.app.Config.Workspace
	if len(servers) > 0 {
		go func() {
			s.extra.mcp.ConnectEnabled(s.ctx, servers, cwd)
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.ctx.Err() == nil {
				s.sendState()
			}
		}()
	}
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		defer s.extra.mcp.Close()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-ticker.C:
				s.mu.Lock()
				s.tickAutomation(dir)
				s.mu.Unlock()
			}
		}
	}()
}

func (s *webServer) extraState() extraMap {
	servers := []extraMap{}
	for _, entry := range mcpServers(s.config) {
		safe := maps.Clone(entry)
		delete(safe, "env")
		servers = append(servers, safe)
	}
	return extraMap{"preferences": preferences(s.config), "modelProfiles": safeProfiles(s.config, false), "activeModelProfileId": s.config["activeModelProfileId"],
		"capabilities": extraMap{"skills": s.listSkills(), "mcpServers": servers}}
}

func (s *webServer) extraRoute(method, path string, body extraMap) (int, any) {
	if s.prepared && method == "POST" {
		return webError(409, "正在切换后端")
	}
	switch method + " " + path {
	case "GET skills", "POST skills":
		return s.skillRoute(method, body)
	case "GET changes", "POST changes/stage", "POST changes/revert", "POST changes/commit":
		return s.gitRoute(path, body)
	case "GET automations", "POST automations", "POST automations/delete", "POST automations/resume", "POST automations/schedule", "POST automations/stop", "POST automations/worktree/remove":
		return s.automationRoute(method, path, body)
	case "GET mcp/catalog", "POST mcp/servers", "POST mcp/servers/delete", "POST mcp/servers/enabled", "POST mcp/test":
		return s.mcpRoute(path, body)
	case "GET model/discover", "GET usage/balance", "POST model/test":
		return s.probe(path)
	case "POST preferences", "GET model-profiles/export", "POST model-profiles/select", "POST model-profiles/save", "POST model-profiles/delete", "POST model-profiles/import":
		return s.profileRoute(path, body)
	}
	return 0, nil
}

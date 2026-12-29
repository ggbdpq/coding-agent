package shell

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gcode/internal/kernel"
	"gcode/internal/plugins/tools"
	"gcode/internal/providers"
)

func extraFixture(t *testing.T) *webServer {
	t.Helper()
	data, workspace := t.TempDir(), t.TempDir()
	t.Setenv("GCODE_KEYSTORE", "off")
	t.Setenv("GCODE_DATA_DIR", data)
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CEILING_DIRECTORIES", os.TempDir())
	app := &kernel.App{Config: &kernel.Config{GocodeDir: data, Workspace: workspace, Desktop: true, ContextLimit: 100000, Approval: "normal"}, Registry: kernel.NewRegistry(), Yolo: &kernel.YoloRef{}, PlanMode: &kernel.YoloRef{}}
	app.Registry.MustRegister(kernel.Plugin{Provider: providers.OpenAIPlugin})
	return newWebServer(t.Context(), app)
}

func extraReq(t *testing.T, s *webServer, path string, body map[string]any, want int) map[string]any {
	t.Helper()
	method := "GET"
	var b []byte
	if body != nil {
		method = "POST"
		b, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, "http://localhost"+s.prefix+path, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	output := map[string]any{}
	if err := json.Unmarshal(rec.Body.Bytes(), &output); err != nil || rec.Code != want {
		t.Fatalf("%s returned %d want %d, %v", path, rec.Code, want, err)
	}
	if strings.Contains(rec.Body.String(), "private-test-value") {
		t.Fatal("credential in response")
	}
	return output
}
func TestExtrasSkillsPreferencesAndProfiles(t *testing.T) {
	s := extraFixture(t)
	extraReq(t, s, "skills", map[string]any{"name": "../test.md", "content": "x", "scope": "global"}, 400)
	extraReq(t, s, "skills", map[string]any{"name": "test.md", "content": "# 技能", "scope": "global"}, 200)
	if got := extraReq(t, s, "skills?scope=global&name=test.md", nil, 200)["content"]; got != "# 技能" {
		t.Fatalf("skill %v", got)
	}
	extraReq(t, s, "preferences", map[string]any{"fontSize": 14, "theme": "dark"}, 200)
	extraReq(t, s, "preferences", map[string]any{"fontSize": 12}, 400)
	extraReq(t, s, "model-profiles/save", map[string]any{"name": "a", "model": "fake", "baseUrl": "http://127.0.0.1:1", "apiKey": "private-test-value"}, 200)
	state := extraReq(t, s, "state", nil, 200)
	id := state["activeModelProfileId"]
	if id == nil || state["preferences"].(map[string]any)["theme"] != "dark" {
		t.Fatal("missing profile or preferences")
	}
	extraReq(t, s, "model-profiles/save", map[string]any{"name": "a", "id": id, "baseUrl": "http://127.0.0.1:2"}, 400)
	extraReq(t, s, "model-profiles/delete", map[string]any{"id": id}, 400)
	extraReq(t, s, "model-profiles/select", map[string]any{"id": id}, 200)
	imp := extraReq(t, s, "model-profiles/import", map[string]any{"profiles": []any{map[string]any{"name": "b", "model": "fake", "apiKey": "private-test-value", "baseUrl": "https://example.invalid/"}, map[string]any{"name": "c", "model": "fake", "baseUrl": "https://example.invalid"}}}, 200)
	if imp["imported"] != float64(1) {
		t.Fatal("bad import")
	}
	profiles := extraReq(t, s, "model-profiles/export", nil, 200)["profiles"].([]any)
	if len(profiles) != 2 || profiles[1].(map[string]any)["hasApiKey"] != false {
		t.Fatal("unexpected export")
	}
	extraReq(t, s, "mcp/servers", map[string]any{"name": "test", "command": "fixture", "env": map[string]any{"SECRET": "private-test-value"}}, 200)
	extraReq(t, s, "mcp/servers", map[string]any{"name": "../bad", "command": "fixture"}, 400)
	extraReq(t, s, "mcp/catalog", nil, 200)
}

func TestExtrasProbeProtection(t *testing.T) {
	s := extraFixture(t)
	s.app.Registry = kernel.NewRegistry().MustRegister(kernel.Plugin{Provider: providers.AnthropicPlugin}, kernel.Plugin{Provider: providers.OpenAIPlugin})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("x-api-key") != "private-test-value" || r.Header.Get("Authorization") != "" || r.Header.Get("anthropic-version") != "2023-06-01" {
				t.Error("unexpected protocol")
			}
			http.Error(w, "private-test-value-sensitive-suffix", 403)
		case "/models":
			http.Redirect(w, r, "/should-never-connect", http.StatusFound)
		default:
			t.Error("redirect followed")
		}
	}))
	defer srv.Close()
	extraReq(t, s, "model-profiles/save", extraMap{"name": "old", "model": "x", "baseUrl": srv.URL, "apiKey": "private-test-value-sensitive-suffix"}, 200)
	extraReq(t, s, "model/discover", nil, 502)
	extraReq(t, s, "model-profiles/save", extraMap{"name": "new", "model": "x", "baseUrl": srv.URL, "apiKey": "private-test-value", "protocol": "anthropic"}, 200)
	msg := webText(extraReq(t, s, "model/discover", nil, 502), "error")
	if strings.Contains(msg, "sensitive-suffix") || !strings.Contains(msg, "凭证已隐藏") {
		t.Fatal("partial key in error")
	}
	extraReq(t, s, "usage/balance", nil, 400)
	extraReq(t, s, "model-profiles/save", extraMap{"name": "copy", "model": "x", "baseUrl": srv.URL, "useActiveKey": true, "sourceModelProfileId": "stale"}, 400)
}

func TestExtrasProfileRestart(t *testing.T) {
	for _, corrupt := range []bool{true, false} {
		s := extraFixture(t)
		extraReq(t, s, "model-profiles/save", extraMap{"name": "current", "model": "fake", "baseUrl": "https://example.invalid", "apiKey": "private-test-value"}, 200)
		cfg := *s.app.Config
		if corrupt {
			config := s.config
			extraList(config["modelProfiles"])[0]["protocol"] = "invalid"
			data, _ := json.Marshal(config)
			if err := webWrite(filepath.Join(cfg.GocodeDir, "config.json"), data); err != nil {
				t.Fatal(err)
			}
		} else {
			cfg.Model = "environment-override"
			cfg.APIKey = "temporary-environment-only"
		}
		app := &kernel.App{Config: &cfg, Registry: s.app.Registry, Yolo: &kernel.YoloRef{}, PlanMode: &kernel.YoloRef{}}
		restored := newWebServer(t.Context(), app)
		state := extraReq(t, restored, "state", nil, 200)
		if state["activeModelProfileId"] != nil {
			t.Fatal("stale active profile")
		}
		if corrupt {
			if state["ready"] != false || len(state["modelProfiles"].([]any)) != 0 {
				t.Fatal("invalid profile exposed")
			}
			extraReq(t, restored, "model-profiles/save", extraMap{"name": "fixed", "model": "fake", "baseUrl": "https://example.invalid", "apiKey": "private-test-value"}, 200)
			if extraReq(t, restored, "state", nil, 200)["configError"] != nil {
				t.Fatal("profile not repaired")
			}
		} else {
			if len(state["modelProfiles"].([]any)) != 1 {
				t.Fatal("environment overwrote saved profile")
			}
			extraReq(t, restored, "preferences", extraMap{"theme": "dark"}, 200)
			data, err := os.ReadFile(filepath.Join(cfg.GocodeDir, "config.json"))
			if err != nil || strings.Contains(string(data), cfg.APIKey) || strings.Contains(string(data), cfg.Model) {
				t.Fatal("preference change persisted environment model or credential")
			}
		}
	}
}

func TestProfileSaveReadOnly(t *testing.T) {
	s := extraFixture(t)
	dir := s.app.Config.GocodeDir
	extraReq(t, s, "model-profiles/save", extraMap{"name": "initial", "model": "one", "baseUrl": "http://127.0.0.1:1", "apiKey": "private-test-value"}, 200)
	file := filepath.Join(dir, "config.json")
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	extraReq(t, s, "model-profiles/save", extraMap{"name": "other", "model": "two", "baseUrl": "http://127.0.0.1:2", "apiKey": "private-test-value"}, 500)
	after, err := os.ReadFile(file)
	if err != nil || string(before) != string(after) || s.app.Config.Model != "one" {
		t.Fatal("failed update changed profile")
	}
}

func TestExtrasGit(t *testing.T) {
	s := extraFixture(t)
	cwd := s.app.Config.Workspace
	initExtraRepo(t, cwd)
	file := filepath.Join(cwd, "中文.txt")
	if err := os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	s.app.Journal = []kernel.Change{
		{Path: file, Before: []byte("original"), After: []byte("first"), Existed: true, Mode: 0600},
		{Path: file, Before: []byte("first"), After: []byte("changed"), Existed: true, Mode: 0600},
	}
	s.saveJournal()
	s.app.Journal = nil
	s.loadJournal()
	files := extraReq(t, s, "changes", nil, 200)["files"].([]any)
	if len(files) != 1 || files[0].(map[string]any)["revertable"] != true {
		t.Fatal(files)
	}
	extraReq(t, s, "changes/stage", map[string]any{"paths": []string{"../no"}, "staged": true}, 400)
	if err := os.WriteFile(file, []byte("manual"), 0600); err != nil {
		t.Fatal(err)
	}
	extraReq(t, s, "changes/revert", map[string]any{"path": "中文.txt"}, 409)
	if err := os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	extraReq(t, s, "changes/revert", map[string]any{"path": "中文.txt"}, 200)
	if got, _ := os.ReadFile(file); string(got) != "original" {
		t.Fatal("user baseline lost")
	}
	for _, stage := range []bool{true, false, true} {
		extraReq(t, s, "changes/stage", map[string]any{"paths": []string{"中文.txt"}, "staged": stage}, 200)
	}
	extraReq(t, s, "changes/commit", map[string]any{"message": "test"}, 200)
	extraReq(t, s, "changes/commit", map[string]any{"message": "empty"}, 409)
}

func initExtraRepo(t *testing.T, cwd string) {
	t.Helper()
	for _, args := range [][]string{{"init", "-q"}, {"config", "user.name", "testing"}, {"config", "user.email", "test@example.invalid"}, {"commit", "--allow-empty", "-m", "base"}} {
		if _, err := runGit(cwd, args...); err != nil {
			t.Fatal(err)
		}
	}
}
func TestExtrasModelAndAutomation(t *testing.T) {
	s := extraFixture(t)
	s.app.Registry.MustRegister(kernel.Plugin{Tool: tools.NewWrite()})
	initExtraRepo(t, s.app.Config.Workspace)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-test-value" {
			t.Error("auth")
		}
		switch r.URL.Path {
		case "/models":
			fmt.Fprint(w, `{"data":[{"id":"b"},{"id":"a"},{"id":"b"}]}`)
		case "/user/balance":
			fmt.Fprint(w, `{"is_available":true,"balance_infos":[{"total_balance":"5"}]}`)
		case "/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			var req struct{ Messages []kernel.ChatMessage }
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) == 0 {
				t.Error("model messages")
				return
			}
			if req.Messages[len(req.Messages)-1].Text() == "task" {
				fmt.Fprintln(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"task-write","function":{"name":"write","arguments":"{\"file_path\":\"result.txt\",\"content\":\"worktree only\"}"}}]}}]}`)
				fmt.Fprint(w, "\ndata: [DONE]\n\n")
				return
			}
			fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"已完成"}}],"usage":{"prompt_tokens":9,"completion_tokens":2}}`)
			fmt.Fprint(w, "\ndata: [DONE]\n\n")
		default:
			t.Error("unexpected endpoint")
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	extraReq(t, s, "model-profiles/save", map[string]any{"name": "p", "baseUrl": srv.URL, "apiKey": "private-test-value", "model": "test"}, 200)
	if got := extraReq(t, s, "model/discover", nil, 200)["models"].([]any); len(got) != 2 || got[0] != "a" {
		t.Fatal(got)
	}
	extraReq(t, s, "usage/balance", nil, 200)
	extraReq(t, s, "model/test", map[string]any{}, 200)
	id := extraReq(t, s, "automations", map[string]any{"name": "测试", "prompt": "task", "intervalMinutes": 5, "worktree": true}, 200)["id"]
	var branch string
	deadline := time.Now().Add(15 * time.Second)
	for {
		task := extraReq(t, s, "automations", nil, 200)["automations"].([]any)[0].(map[string]any)
		if task["status"] != "running" || time.Now().After(deadline) {
			if task["status"] != "completed" || task["resultText"] != "已完成" || task["branch"] == nil {
				t.Fatal(task)
			}
			branch = task["branch"].(string)
			if data, err := os.ReadFile(filepath.Join(task["worktreePath"].(string), "result.txt")); err != nil || string(data) != "worktree only" {
				t.Fatalf("no worktree output: %v", err)
			}
			if _, err := os.Stat(filepath.Join(s.app.Config.Workspace, "result.txt")); !os.IsNotExist(err) {
				t.Fatal("main tree changed")
			}
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	extraReq(t, s, "automations/resume", map[string]any{"id": id}, 409)
	extraReq(t, s, "automations/delete", map[string]any{"id": id}, 409)
	extraReq(t, s, "automations/worktree/remove", map[string]any{"id": id, "mode": "merged"}, 409)
	if _, err := runGit(s.app.Config.Workspace, "merge", "--ff-only", branch); err != nil {
		t.Fatal(err)
	}
	extraReq(t, s, "automations/worktree/remove", map[string]any{"id": id, "mode": "merged"}, 200)
	extraReq(t, s, "automations/delete", map[string]any{"id": id}, 200)
}

func TestAutomationSwitchLock(t *testing.T) {
	s := extraFixture(t)
	started := make(chan struct{}, 2)
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, ": wait\n\n")
		w.(http.Flusher).Flush()
		started <- struct{}{}
		select {
		case <-r.Context().Done():
		case <-done:
		}
	}))
	defer srv.Close()
	defer close(done)
	extraReq(t, s, "model-profiles/save", extraMap{"name": "p", "model": "test", "baseUrl": srv.URL, "apiKey": "private-test-value"}, 200)
	id := extraReq(t, s, "automations", extraMap{"name": "定时", "prompt": "run", "intervalMinutes": 5}, 200)["id"].(string)
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("no request")
	}
	extraReq(t, s, "runtime/prepare", extraMap{}, 409)
	extraReq(t, s, "send", extraMap{"text": "blocked"}, 409)
	extraReq(t, s, "automations/stop", extraMap{"id": id}, 200)
	deadline := time.Now().Add(5 * time.Second)
	for {
		task := extraReq(t, s, "automations", nil, 200)["automations"].([]any)[0].(extraMap)
		if task["status"] == "stopped" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("automation stop failed")
		}
		time.Sleep(15 * time.Millisecond)
	}
	extraReq(t, s, "runtime/prepare", extraMap{}, 200)
	dir := filepath.Join(s.app.Config.GocodeDir, "automations")
	task, _ := loadAutomation(dir, id)
	task.Next = 1
	if err := saveAutomation(dir, task); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.tickAutomation(dir)
	running := s.automationRunning()
	s.mu.Unlock()
	if running {
		t.Fatal("scheduler started after switch preparation")
	}
	extraReq(t, s, "runtime/cancel", extraMap{}, 200)
	s.mu.Lock()
	s.tickAutomation(dir)
	s.mu.Unlock()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("no scheduler restart")
	}
	extraReq(t, s, "automations/stop", extraMap{"id": id}, 200)
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if task := extraReq(t, s, "automations", nil, 200)["automations"].([]any)[0].(extraMap); task["status"] == "stopped" {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("scheduler did not stop")
}

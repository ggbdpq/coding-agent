package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"gcode/internal/core"
	"gcode/internal/kernel"
)

type automationTask struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Workspace  string `json:"workspace"`
	Prompt     string `json:"prompt"`
	Status     string `json:"status"`
	CreatedAt  int64  `json:"createdAt"`
	SessionID  string `json:"sessionId,omitempty"`
	FinishedAt int64  `json:"finishedAt,omitempty"`
	Result     string `json:"resultText,omitempty"`
	Error      string `json:"error,omitempty"`
	Input      *int   `json:"promptTokens,omitempty"`
	Output     *int   `json:"completionTokens,omitempty"`
	Worktree   bool   `json:"worktree,omitempty"`
	Path       string `json:"worktreePath,omitempty"`
	Pending    bool   `json:"worktreeCleanupPending,omitempty"`
	Interval   int    `json:"intervalMinutes,omitempty"`
	Next       int64  `json:"nextRunAt,omitempty"`
	Paused     *bool  `json:"paused,omitempty"`
	Branch     string `json:"branch,omitempty"`
}

type runningAutomation struct {
	id     string
	cancel context.CancelFunc
}

func (s *webServer) automationRunning() bool { return s.extra.automation != nil }

var taskID = regexp.MustCompile(`^[a-zA-Z0-9_-]{8,80}$`)

func loadAutomation(dir, id string) (automationTask, bool) {
	var task automationTask
	if !taskID.MatchString(id) {
		return task, false
	}
	file := filepath.Join(dir, id+".json")
	if st, err := os.Lstat(file); err != nil || !st.Mode().IsRegular() {
		return task, false
	}
	data, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(data, &task) != nil || task.ID != id {
		return automationTask{}, false
	}
	task.Branch = ""
	return task, true
}

func automationList(dir string) []automationTask {
	entries, _ := os.ReadDir(dir)
	list := []automationTask{}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		task, ok := loadAutomation(dir, strings.TrimSuffix(e.Name(), ".json"))
		if !ok {
			task = automationTask{ID: e.Name(), Name: e.Name(), Status: "error", Error: "任务记录损坏"}
		}
		list = append(list, task)
	}
	slices.SortStableFunc(list, func(a, b automationTask) int { return int(b.CreatedAt - a.CreatedAt) })
	return list
}

func saveAutomation(dir string, task automationTask) error {
	if !taskID.MatchString(task.ID) {
		return errors.New("任务标识损坏")
	}
	data, err := json.MarshalIndent(task, "", "  ")
	if err != nil {
		return err
	}
	return webWrite(filepath.Join(dir, task.ID+".json"), data)
}

func (s *webServer) automationRoute(method, path string, body extraMap) (int, any) {
	cfg := s.app.Config
	dir := filepath.Join(cfg.GocodeDir, "automations")
	if method == "GET" {
		tasks := automationList(dir)
		for i, t := range tasks {
			if t.Path != "" || t.Pending {
				tasks[i].Branch = t.branch()
			}
		}
		return 200, extraMap{"automations": tasks}
	}
	if path == "automations" && s.busy {
		return webError(409, "主会话正在运行，请等待完成或先停止")
	}
	if path == "automations" || path == "automations/resume" {
		if cfg.APIKey == "" || cfg.BaseURL == "" || cfg.Model == "" || s.app.Provider == nil {
			return webError(400, "请先保存有效的模型配置")
		}
	}
	if path == "automations" {
		name, prompt := trimmed(body, "name"), trimmed(body, "prompt")
		if name == "" || stringLength(name) > 80 {
			return webError(400, "任务名称须为 1–80 个字符")
		}
		if prompt == "" || stringLength(prompt) > 20000 {
			return webError(400, "任务提示词须为 1–20000 个字符")
		}
		if v, ok := body["workspace"]; cfg.Workspace == "" || ok && v != cfg.Workspace {
			return webError(400, "自动化任务当前仅支持在当前项目运行")
		}
		interval := 0
		if v, ok := body["intervalMinutes"]; ok {
			interval = positiveInteger(v)
			if interval < 5 || interval > 525600 {
				return webError(400, "重复执行间隔须为 5–525600 分钟的整数")
			}
		}
		if s.automationRunning() {
			return webError(409, "已有自动化任务正在运行（与主会话共用工作目录基准），请等待完成或先停止")
		}
		task := automationTask{ID: extraID(), Name: name, Prompt: prompt, Workspace: cfg.Workspace, CreatedAt: time.Now().UnixMilli(), Interval: interval, Worktree: body["worktree"] == true}
		if err := s.startAutomation(dir, task, false); err != nil {
			return s.extraFailure(500, err)
		}
		return 200, extraMap{"ok": true, "id": task.ID}
	}
	id := webText(body, "id")
	running := s.automationRunning() && s.extra.automation.id == id
	if path == "automations/stop" {
		if !running {
			return webError(404, "没有正在运行的自动化任务")
		}
		s.extra.automation.cancel()
		return webOK()
	}
	mode := webText(body, "mode")
	if path == "automations/worktree/remove" && mode != "merged" && mode != "discard" {
		return webError(400, "mode 须显式为 merged 或 discard")
	}
	task, ok := loadAutomation(dir, id)
	if !ok {
		return webError(404, "没有这个自动化任务")
	}
	switch path {
	case "automations/schedule":
		paused, ok := body["paused"].(bool)
		if !ok {
			return webError(400, "paused 须为布尔值")
		}
		if !paused && task.Pending {
			return webError(409, "请先完成 worktree 清理，再恢复调度")
		}
		task.Paused = &paused
		if err := saveAutomation(dir, task); err != nil {
			return s.extraFailure(500, err)
		}
	case "automations/delete":
		if running {
			return webError(409, "任务正在运行，停止后才能删除")
		}
		root := filepath.Join(dir, id)
		if _, err := os.Lstat(filepath.Join(root, "worktree")); task.Path != "" || task.Pending || !os.IsNotExist(err) {
			return webError(409, "请先合并或显式丢弃并清理 worktree，再删除任务")
		}
		if err := os.RemoveAll(root); err != nil {
			return s.extraFailure(500, err)
		}
		if err := os.Remove(filepath.Join(dir, id+".json")); err != nil {
			return s.extraFailure(500, err)
		}
	case "automations/worktree/remove":
		if running {
			return webError(409, "任务正在运行，结束后才能清理 worktree")
		}
		return s.cleanWorktree(dir, task, mode)
	case "automations/resume":
		if task.Pending {
			return webError(409, "请先完成 worktree 清理，再继续任务")
		}
		if running {
			return webError(409, "该任务正在运行")
		}
		if task.Status == "completed" {
			return webError(409, "任务已完成，无需继续")
		}
		if s.busy || s.automationRunning() {
			return webError(409, "主会话或另一自动化任务正在运行，请等待完成或先停止")
		}
		if err := s.startAutomation(dir, task, true); err != nil {
			return s.extraFailure(500, err)
		}
	}
	return webOK()
}

// 调度、切换准备和主会话受同一把锁串行化，先落盘下一触发时间再执行。
func (s *webServer) tickAutomation(dir string) {
	if s.busy || s.prepared || s.automationRunning() || s.ctx.Err() != nil {
		return
	}
	defer s.global(extraMap{"type": "automation"})
	now := time.Now().UnixMilli()
	for _, task := range automationList(dir) {
		if task.Interval < 5 || task.Interval > 525600 || task.Pending || task.Next > now || task.Status == "interrupted" || task.Status == "running" {
			continue
		}
		task.Next = now + int64(task.Interval)*60000
		if task.Paused != nil && *task.Paused {
			_ = saveAutomation(dir, task)
			continue
		}
		if s.app.Provider == nil || !s.ready() {
			return
		}
		if err := s.startAutomation(dir, task, false); err != nil {
			s.storageError = s.safe(err.Error())
		}
		return
	}
}

func (s *webServer) startAutomation(dir string, task automationTask, resume bool) error {
	root := filepath.Join(dir, task.ID)
	for _, path := range []string{dir, root, filepath.Join(root, "sessions")} {
		if st, err := os.Lstat(path); err == nil && (!st.IsDir() || st.Mode()&os.ModeIrregular != 0) {
			return errors.New("任务目录归属不符，拒绝执行")
		}
	}
	store, err := core.NewSessionStore(filepath.Join(root, "sessions"))
	if err != nil {
		return err
	}
	messages := []kernel.ChatMessage{{Role: "system"}}
	prompt := task.Prompt
	if resume {
		prompt = "继续完成该任务；若无法继续，说明已完成的阶段与阻碍。"
		if task.SessionID != "" {
			history := store.Load(filepath.Join(root, "sessions", task.SessionID+".jsonl"))
			for _, m := range history {
				if m.Role != "system" {
					messages = append(messages, m)
				}
			}
		}
	}
	store.Start(extraMap{"cwd": task.Workspace, "model": s.app.Config.Model, "yolo": true})
	for _, m := range messages[1:] {
		store.Append(m)
	}
	task.SessionID, task.Status, task.Error, task.Result, task.FinishedAt = store.CurrentID(), "running", "", "", 0
	task.Input, task.Output = nil, nil
	if err := saveAutomation(dir, task); err != nil {
		return err
	}
	cfg := *s.app.Config
	cfg.Workspace = task.Workspace
	app := &kernel.App{Config: &cfg, Provider: s.app.Provider, Registry: s.app.Registry, Yolo: &kernel.YoloRef{Value: true}, PlanMode: &kernel.YoloRef{}, Store: store, Messages: messages}
	ctx, cancel := context.WithCancel(s.ctx)
	s.extra.automation = &runningAutomation{id: task.ID, cancel: cancel}
	servers := mcpServers(s.config)
	go func() {
		defer cancel()
		var input, output int
		var result string
		var err error
		if task.Worktree || task.Path != "" {
			s.mu.Lock()
			cfg.Workspace, err = prepareWorktree(dir, task)
			s.mu.Unlock()
			if err != nil {
				err = fmt.Errorf("worktree 准备失败（工作区须为 git 仓库）：%w", err)
			}
		}
		if err == nil && webDirectory(cfg.Workspace) == "" {
			err = errors.New("项目目录不可用")
		}
		if err == nil {
			app.Messages[0].Content = kernel.StrPtr(core.BuildSystemPrompt(cfg.Workspace, cfg.GocodeDir) + s.extra.mcp.Prompt(servers))
			err = core.RunUserTurn(ctx, app, prompt, core.TurnHooks{ExtraTools: s.extra.mcp.Tools(servers), Check: func(string, string) bool { return true }, Emit: func(e kernel.AgentEvent) {
				if e.Type == kernel.EvUsage {
					input += e.PromptTokens
					output += e.CompletionTokens
				}
			}})
			for i := len(app.Messages) - 1; i >= 0; i-- {
				if app.Messages[i].Role == "assistant" {
					result = app.Messages[i].Text()
					break
				}
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.extra.automation = nil
		next, ok := loadAutomation(dir, task.ID)
		if !ok {
			s.storageError = "读取自动化任务记录失败"
			return
		}
		next.FinishedAt = time.Now().UnixMilli()
		switch {
		case s.ctx.Err() != nil:
			next.Status = "interrupted"
		case ctx.Err() != nil:
			next.Status, next.Error = "stopped", "已停止"
		case err != nil:
			next.Status, next.Error = "error", s.safe(err.Error())
		default:
			next.Input, next.Output = &input, &output
			if result == "" {
				next.Status, next.Error = "error", "模型未返回文本"
			} else {
				next.Status, next.Result = "completed", s.safe(result)
			}
		}
		if next.Interval > 0 {
			next.Next = next.FinishedAt + int64(next.Interval)*60000
		}
		if err := saveAutomation(dir, next); err != nil {
			s.storageError = s.safe(err.Error())
			return
		}
		event := extraMap{"type": "automation", "id": task.ID, "name": next.Name, "status": next.Status}
		if next.Result != "" {
			event["resultText"] = next.Result
		}
		s.global(event)
		s.global(extraMap{"type": "automation", "id": task.ID, "status": next.Status})
	}()
	return nil
}

package shell

import (
	"context"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"regexp"
	"slices"
	"strings"
	"time"
)

var validQueueID = regexp.MustCompile("^[A-Za-z0-9_-]{1,80}$")

func (s *webServer) clearQueue(reason string) {
	if s.queued == nil {
		return
	}
	text := webText(s.queued, "text")
	s.queued = nil
	s.receipt["cancelled"] = true
	s.event(map[string]any{"type": "command", "output": "待执行输入已取消：" + reason + "\n" + text})
}
func (s *webServer) control(path string, b map[string]any) (int, any) {
	text := strings.TrimSpace(webText(b, "text"))
	id := webText(b, "id")
	switch path {
	case "send":
		if s.busy {
			return webError(409, "上一轮还在跑，先停止或等它结束")
		}
		if s.automationRunning() {
			return webError(409, "自动化任务正在运行，请等待完成或先停止任务")
		}
		if !s.ready() {
			return webError(409, "请先在模型设置中完成模型与项目配置")
		}
		if text == "" {
			return webError(400, "空输入")
		}
		s.startTurn(text)
	case "queue":
		if _, ok := b["id"]; !ok {
			id = webID()
		}
		session, okSession := b["sessionId"].(string)
		turn, okTurn := b["turnId"].(string)
		if text == "" || !validQueueID.MatchString(id) || !okSession || !okTurn {
			return webError(400, "排队须携带有效 id、text、sessionId 和 turnId")
		}
		if s.receipt["id"] == id {
			if s.receipt["text"] != text || s.receipt["sessionId"] != session || s.receipt["turnId"] != turn {
				return webError(409, "此排队 id 已用于另一条输入或轮次")
			}
		} else {
			if !s.busy || s.owner["sessionId"] != session || s.owner["turnId"] != turn || s.seen[id] || s.queued != nil {
				return webError(409, "当前轮次已变化或已有一条待执行输入")
			}
			s.queued = map[string]any{"id": id, "text": text, "sessionId": session}
			s.seen[id] = true
			s.receipt = map[string]any{"id": id, "text": text, "sessionId": session, "turnId": turn}
			s.sendState()
		}
		return 200, map[string]any{"ok": true, "id": id, "state": s.snapshot()}
	case "queue/cancel":
		if s.queued["id"] != id {
			if s.receipt["id"] == id && s.receipt["cancelled"] == true {
				return 200, map[string]any{"ok": true, "state": s.snapshot()}
			}
			return webError(404, "没有这条待执行输入；已开始执行的轮次请使用停止")
		}
		s.clearQueue("用户取消排队")
		return s.changed()
	case "permission":
		approval, ok := s.pending[id]
		choice := core.PermissionDecision(webText(b, "decision"))
		if !ok || (choice != core.DecisionAllow && choice != core.DecisionDeny && choice != core.DecisionAlways && choice != core.DecisionScoped) {
			return webError(404, "没有这个待确认请求")
		}
		delete(s.pending, id)
		if approval.request["once"] == true && choice != core.DecisionDeny {
			choice = core.DecisionAllow
		}
		approval.answer <- choice
		if len(s.pending) == 0 {
			s.status = "running"
		}
		s.sendState()
	case "abort":
		s.clearQueue("用户停止当前轮次")
		if s.abort != nil {
			s.abort()
		}
		s.owner = nil
		clear(s.pending)
		s.sendState()
	}
	return webOK()
}
func (s *webServer) ask(ctx context.Context, r core.PermissionRequest) core.PermissionDecision {
	s.mu.Lock()
	if ctx.Err() != nil {
		s.mu.Unlock()
		return core.DecisionDeny
	}
	id := webID()
	request := map[string]any{"type": "permission", "id": id, "tool": r.Tool, "preview": r.Preview}
	if r.Once {
		request["once"] = true
	} else if r.GrantKey != "" {
		request["grantKey"] = r.GrantKey
		request["grantLabel"] = r.GrantLabel
	}
	answer := make(chan core.PermissionDecision, 1)
	s.pending[id] = webApproval{request: request, answer: answer}
	s.status = "waiting_approval"
	s.event(request)
	s.mu.Unlock()
	select {
	case decision := <-answer:
		return decision
	case <-ctx.Done():
		s.mu.Lock()
		delete(s.pending, id)
		if len(s.pending) == 0 && s.status == "waiting_approval" {
			s.status = "running"
			s.sendState()
		}
		s.mu.Unlock()
		return core.DecisionDeny
	}
}

func (s *webServer) safe(message string) string {
	keys := []string{s.app.Config.APIKey}
	for _, p := range extraList(s.config["modelProfiles"]) {
		keys = append(keys, webText(p, "apiKey"))
	}
	slices.SortFunc(keys, func(a, b string) int { return len(b) - len(a) })
	for _, key := range keys {
		if key != "" {
			message = strings.ReplaceAll(message, key, "[凭证已隐藏]")
		}
	}
	return strings.ReplaceAll(message, s.prefix, "/[本地服务地址已隐藏]/")
}
func (s *webServer) bridge(ev kernel.AgentEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := map[string]any{"type": ev.Type}
	switch ev.Type {
	case kernel.EvTurnStart:
		s.turnID = ev.ID
		s.status = "running"
		e["id"] = ev.ID
	case kernel.EvUser:
		e["text"] = ev.Text
	case kernel.EvTextDelta:
		e["type"] = "text"
		e["delta"] = ev.Delta
	case kernel.EvToolCall:
		e["call_id"] = ev.CallID
		e["name"] = ev.Name
		e["args"] = ev.Args
	case kernel.EvToolResult:
		e["call_id"] = ev.CallID
		e["name"] = ev.Name
		e["summary"] = ev.Summary
		e["ms"] = ev.Ms
		e["output"] = ev.Output
		s.saveJournal()
	case kernel.EvUsage:
		e["prompt_tokens"] = ev.PromptTokens
		e["completion_tokens"] = ev.CompletionTokens
	case kernel.EvCompact:
		e["saved_tokens"] = ev.SavedTokens
	case kernel.EvTrimmed:
		e["count"] = ev.Count
	case kernel.EvLimit:
		e["kind"] = ev.Kind
		e["limit"] = ev.Limit
		e["behavior"] = ev.Behavior
	case kernel.EvTurnEnd:
		s.status = string(ev.Reason)
		e["reason"] = s.status
		e["busy"] = s.busy
		if ev.Reason == kernel.TurnAborted {
			s.event(map[string]any{"type": "aborted"})
		}
		if ev.Reason == kernel.TurnError {
			e["error"] = s.safe(ev.Error)
			s.event(map[string]any{"type": "error", "message": e["error"]})
		}
	default:
		return
	}
	s.event(e)
}

// 同步占有轮次，受理回复与下一请求之间没有空闲窗口。队列直接交接 busy。
func (s *webServer) startTurn(text string) {
	ctx, cancel := context.WithCancel(s.ctx)
	s.abort = cancel
	s.busy = true
	s.status = "running"
	s.owner = map[string]any{"sessionId": s.sessionID, "turnId": webID()}
	s.seen = map[string]bool{}
	s.app.Journal = nil
	s.saveJournal()
	s.sendState()
	before, after := webText(s.config, "beforeTurn"), webText(s.config, "afterTurn")
	servers := mcpServers(s.config)
	cwd, dir := s.app.Config.Workspace, s.app.Config.GocodeDir
	go func() {
		defer cancel()
		beforeOK := s.hook(ctx, before, "beforeTurn", "beforeTurn")
		if len(servers) != 0 {
			warm, stop := context.WithTimeout(ctx, 2*time.Second)
			s.extra.mcp.ConnectEnabled(warm, servers, cwd)
			stop()
		}
		prompt := core.BuildSystemPrompt(cwd, dir)
		if s.app.PlanMode.Value {
			marker := "\n# Plan Mode（当前生效）"
			if _, plan, ok := strings.Cut(s.app.Messages[0].Text(), marker); ok {
				prompt += marker + plan
			}
		}
		prompt += s.extra.mcp.Prompt(servers)
		s.app.Messages[0].Content = kernel.StrPtr(prompt)
		err := core.RunUserTurn(ctx, s.app, text, core.TurnHooks{Ask: s.ask, Emit: s.bridge, ExtraTools: s.extra.mcp.Tools(servers)})
		reason := "completed"
		if ctx.Err() != nil {
			reason = "aborted"
		} else if err != nil {
			reason = "error"
		}
		afterOK := s.hook(ctx, after, "afterTurn", reason)
		s.mu.Lock()
		defer s.mu.Unlock()
		clear(s.pending)
		s.yolo = s.app.Yolo.Value
		if err != nil || ctx.Err() != nil || !beforeOK || !afterOK {
			s.clearQueue("当前轮次出错、停止或钩子失败，请检查结果后重新发送")
		}
		if s.queued != nil {
			next := webText(s.queued, "text")
			s.queued = nil
			s.startTurn(next)
			return
		}
		s.abort = nil
		s.busy = false
		s.owner = nil
		s.sendState()
	}()
}

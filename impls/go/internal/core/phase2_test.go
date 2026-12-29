package core

import (
	"context"
	"encoding/json"
	"errors"
	"gcode/internal/kernel"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestUndoAlreadyRemovedAndOversize(t *testing.T) {
	file := filepath.Join(t.TempDir(), "notes.txt")
	app := &kernel.App{Journal: []kernel.Change{{Path: file, After: []byte("removed")}}}
	if path, err := UndoFile(app, file); err != nil || path == "" || len(app.Journal) > 0 {
		t.Fatalf("用户已移除新建文件时应消费快照：%q %v", path, err)
	}
	old := make([]byte, 1<<20+1)
	if err := os.WriteFile(file, old, 0600); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(t.Context(), toolContextKey{}, toolContext{deps: TurnDeps{App: app}})
	err := ApplyChanges(ctx, []kernel.Change{{Path: file, Existed: true, Before: old, After: []byte("small")}})
	if err != nil || len(app.Journal) > 0 {
		t.Fatalf("原文件超过 1MiB，跳过撤销快照：%v", err)
	}
}

func TestMiddlewareAndFinalSummary(t *testing.T) {
	var trace []string
	tool := *fakeTool
	tool.NeedsPermission = true
	tool.Run = func(context.Context, map[string]any) string { trace = append(trace, "run"); return "ok" }
	mw := Middleware{
		BeforeModel: func(*TurnState) Jump { trace = append(trace, "before"); return "" },
		AfterModel:  func(*TurnState, kernel.CompletionResult) Jump { trace = append(trace, "after"); return "" },
		WrapToolCall: func(s *TurnState, c ToolInvocation, next func() ToolOutcome) ToolOutcome {
			trace = append(trace, "outer")
			out := next()
			trace = append(trace, "unwind")
			return out
		},
	}
	client := fakeChat(func(ctx context.Context, m []kernel.ChatMessage, opts kernel.ChatOptions) (kernel.CompletionResult, error) {
		if len(opts.Tools) == 0 {
			trace = append(trace, "summary")
		}
		return toolThenTextClient().Chat(ctx, m, opts)
	})
	var history []kernel.ChatMessage
	err := RunTurn(t.Context(), &history, TurnDeps{Tools: []*kernel.ToolDef{&tool}, Provider: client, Middleware: []Middleware{mw}, MaxRounds: 1,
		Ask: func(context.Context, PermissionRequest) PermissionDecision {
			trace = append(trace, "approval")
			return DecisionAllow
		},
		OnEvent: func(ev kernel.AgentEvent) {
			if ev.Type == kernel.EvLimit {
				trace = append(trace, "limit")
			}
		},
	})
	expected := []string{"before", "after", "outer", "approval", "run", "unwind", "limit", "before", "summary", "after"}
	if err != nil || !slices.Equal(trace, expected) {
		t.Fatalf("顺序 %v，错误 %v", trace, err)
	}
}

func TestScopedDoesNotPassToChild(t *testing.T) {
	app := &kernel.App{Yolo: &kernel.YoloRef{}}
	calls := 0
	d := TurnDeps{App: app, Ask: func(_ context.Context, req PermissionRequest) PermissionDecision {
		calls++
		if req.Once {
			return DecisionDeny
		}
		return DecisionScoped
	}}
	tool := kernel.ToolDef{Name: "write", NeedsPermission: true}
	if !d.permit(t.Context(), &tool, nil) || !d.permit(t.Context(), &tool, nil) || calls != 1 {
		t.Fatalf("授权未记忆，询问 %d 次", calls)
	}
	d.child = true
	app.Yolo.Value = true
	if d.permit(t.Context(), &tool, nil) || calls != 2 {
		t.Fatal("子级不能继承 scoped 或 yolo")
	}
}

type failedCheckpoint struct{ fakeStore }

func (*failedCheckpoint) Checkpoint([]kernel.ChatMessage) error { return errors.New("read only") }
func TestCheckpointFailurePreservesHistory(t *testing.T) {
	for _, summarize := range []bool{true, false} {
		store := &failedCheckpoint{}
		app := fakeTurnApp(summarizerClient(), &fakeStore{})
		app.Store = store
		app.Config.ContextLimit = 10
		app.Messages = historyMessages()
		if !summarize {
			for range 14 {
				app.Messages = append(app.Messages, kernel.ChatMessage{Role: "tool", Content: kernel.StrPtr("original")})
			}
		}
		before := slices.Clone(app.Messages)
		err := RunUserTurn(t.Context(), app, "must not append", TurnHooks{})
		if err == nil || len(store.appended) != 0 || len(app.Messages) != len(before) {
			t.Fatalf("快照失败不能改变历史：摘要=%v，err=%v", summarize, err)
		}
		for i, m := range before {
			if app.Messages[i].Text() != m.Text() {
				t.Fatalf("第 %d 条原文丢失", i)
			}
		}
	}
}

func TestCheckpointReplayBeforeRecovery(t *testing.T) {
	s, err := NewSessionStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Start(nil)
	s.Append(kernel.ChatMessage{Role: "user", Content: kernel.StrPtr("old")})
	s.Checkpoint([]kernel.ChatMessage{{Role: "user", Content: kernel.StrPtr("new")}})
	s.Append(kernel.ChatMessage{Role: "assistant", ToolCalls: []kernel.ToolCall{{ID: "a"}}})
	messages := s.Load(s.filePath)
	if len(messages) != 3 || messages[0].Text() != "new" || messages[2].ToolCallID != "a" {
		t.Fatalf("恢复失败 %+v", messages)
	}
}

func TestSubagentTokenBudgetAndExport(t *testing.T) {
	a := fakeTurnApp(toolThenTextClient(), &fakeStore{})
	calls := 0
	var child []kernel.AgentEvent
	d := TurnDeps{App: a, Tools: []*kernel.ToolDef{fakeTool, {Name: "task"}}, OnChild: func(ev kernel.AgentEvent) { child = append(child, ev) }}
	d.Provider = fakeChat(func(ctx context.Context, m []kernel.ChatMessage, opts kernel.ChatOptions) (kernel.CompletionResult, error) {
		calls++
		if calls == 1 {
			if len(m) != 2 || m[1].Text() != "isolated" || len(opts.Tools) != 1 {
				t.Fatalf("子上下文不符 %+v", m)
			}
			opts.OnUsage(kernel.Usage{PromptTokens: 5, CompletionTokens: 3})
		} else if len(opts.Tools) != 0 {
			t.Fatal("超限时仍有工具")
		}
		return toolThenTextClient().Chat(ctx, m, opts)
	})
	ctx := context.WithValue(t.Context(), toolContextKey{}, toolContext{deps: d, id: "parent-id"})
	result := RunSubagent(ctx, map[string]any{"description": "hidden", "prompt": "isolated", "tools": []string{"fake", "task"}, "budget": map[string]any{"maxTokens": 8}})
	_, data, _ := strings.Cut(result, "\n")
	var decoded map[string]any
	if err := json.Unmarshal([]byte(data), &decoded); err != nil || decoded["status"] != "limit" || calls != 2 || len(child) == 0 {
		t.Fatalf("预算返回错误 %s", result)
	}
	for _, ev := range child {
		if ev.Depth != 1 || ev.ParentCallID != "parent-id" {
			t.Fatalf("错误的子事件 %+v", ev)
		}
	}
}

func TestCancelPendingApproval(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	store := &fakeStore{}
	app := fakeTurnApp(toolThenTextClient(), store)
	app.Registry = kernel.NewRegistry()
	tool := *fakeTool
	tool.NeedsPermission = true
	tool.Run = func(context.Context, map[string]any) string { t.Fatal("审批取消后不得执行"); return "" }
	app.Registry.MustRegister(kernel.Plugin{Tool: &tool})
	app.Yolo.Value = false
	var events eventCollector
	err := RunUserTurn(ctx, app, "test", TurnHooks{
		Emit: events.emit, Ask: func(context.Context, PermissionRequest) PermissionDecision { cancel(); return DecisionDeny },
	})
	if err != context.Canceled || len(toolResults(events.list)) != 0 || len(store.appended) != 3 || store.appended[2].Text() != "（用户中止，未执行）" {
		t.Fatalf("取消后出现多余工具结果：%v %+v", err, events.list)
	}
}
func TestGovernBeforeTurnStart(t *testing.T) {
	app := fakeTurnApp(toolThenTextClient(), &fakeStore{})
	app.Messages = []kernel.ChatMessage{{Role: "system", Content: kernel.StrPtr("system")}}
	for range 4 {
		app.Messages = append(app.Messages, kernel.ChatMessage{Role: "tool", Content: kernel.StrPtr(strings.Repeat("a", 300))})
	}
	app.Config.ContextLimit = 440
	var events eventCollector
	if err := RunUserTurn(t.Context(), app, "question", TurnHooks{Emit: events.emit}); err != nil {
		t.Fatal(err)
	}
	if events.list[0].Type != kernel.EvContextEdit || events.list[1].Type != kernel.EvTurnStart {
		t.Fatal("轮前治理必须先于 turn_start")
	}
}
func TestFailClosedMalformedArguments(t *testing.T) {
	for _, raw := range []string{"null", "[]", "{", "{\"path\":1"} {
		tool := *fakeTool
		tool.Run = func(context.Context, map[string]any) string { t.Errorf("执行了非法参数 %s", raw); return "" }
		n := 0
		client := fakeChat(func(context.Context, []kernel.ChatMessage, kernel.ChatOptions) (kernel.CompletionResult, error) {
			n++
			m := kernel.ChatMessage{Role: "assistant"}
			if n == 1 {
				m.ToolCalls = []kernel.ToolCall{{ID: "a", Function: kernel.ToolCallFunction{Name: "fake", Arguments: raw}}}
			}
			return kernel.CompletionResult{Message: m}, nil
		})
		var messages []kernel.ChatMessage
		if err := RunTurn(t.Context(), &messages, TurnDeps{Provider: client, Tools: []*kernel.ToolDef{&tool}}); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(messages[1].Text(), "fake") {
			t.Error("缺少工具名")
		}
	}
}
func TestPersistBeforeToolStart(t *testing.T) {
	s := &fakeStore{}
	app := fakeTurnApp(toolThenTextClient(), s)
	if err := RunUserTurn(t.Context(), app, "question", TurnHooks{Emit: func(e kernel.AgentEvent) {
		if e.Type == kernel.EvToolCall && len(s.appended) != 2 {
			t.Errorf("工具前已有 %d 条消息，应有 2 条", len(s.appended))
		}
	}}); err != nil {
		t.Fatal(err)
	}
}
func TestRecoverPartialCallGroup(t *testing.T) {
	msgs := []kernel.ChatMessage{{Role: "assistant", ToolCalls: []kernel.ToolCall{{ID: "a"}, {ID: "b"}}}, {Role: "tool", ToolCallID: "b"}}
	got := fixDanglingToolCalls(msgs)
	if len(got) != 3 || got[2].ToolCallID != "a" {
		t.Fatalf("部分工具未补齐 %+v", got)
	}
}

package core

import (
	"context"
	"encoding/json"
	"gcode/internal/kernel"
	"slices"
	"strings"
	"time"
)

type taskSpec struct {
	Description, Prompt string
	Tools               []string
	Budget              struct{ MaxRounds, MaxTokens, TimeoutMs int }
}

// RunSubagent 从调用上下文取得当轮的工具交集和审批通道，不复用父消息和授权。
func RunSubagent(parent context.Context, args map[string]any) string {
	tc, ok := parent.Value(toolContextKey{}).(toolContext)
	if !ok || tc.deps.child {
		return "错误：禁止递归派生子任务"
	}
	spec := taskSpec{Tools: []string{"read", "glob", "grep", "web_fetch"}}
	spec.Budget.MaxRounds = 8
	data, err := json.Marshal(args)
	if err != nil || json.Unmarshal(data, &spec) != nil || strings.TrimSpace(spec.Description) == "" || strings.TrimSpace(spec.Prompt) == "" {
		return "错误：task 需要 description、prompt 和有效工具、预算参数"
	}
	b := spec.Budget
	if b.MaxTokens < 0 || b.MaxRounds < 0 || b.TimeoutMs < 0 || int64(b.TimeoutMs) > int64((1<<63-1)/time.Millisecond) {
		return "错误：子任务预算必须为有效的非负整数"
	}
	if _, exists := args["tools"]; exists && spec.Tools == nil {
		return "错误：tools 必须是工具名数组"
	}
	if raw, exists := args["budget"]; exists && raw == nil {
		return "错误：budget 必须是对象"
	}
	ctx := parent
	if b.TimeoutMs > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(parent, time.Duration(b.TimeoutMs)*time.Millisecond)
		defer cancel()
	}
	available := []string{}
	var tools []*kernel.ToolDef
	for _, t := range tc.deps.Tools {
		if t.Name != "task" && slices.Contains(spec.Tools, t.Name) {
			available = append(available, t.Name)
			tools = append(tools, t)
		}
	}
	history := []kernel.ChatMessage{
		{Role: "system", Content: kernel.StrPtr("你是独立的子智能体。只执行给定任务。第一行总结结论，后续发现用 - 列表表示。")},
		{Role: "user", Content: kernel.StrPtr(spec.Prompt)},
	}
	files := []string{}
	findings := []string{}
	status := "ok"
	usage := kernel.Usage{}
	emit := func(ev kernel.AgentEvent) {
		ev.Depth = 1
		ev.ParentCallID = tc.id
		switch ev.Type {
		case kernel.EvUsage:
			usage.PromptTokens += ev.PromptTokens
			usage.CompletionTokens += ev.CompletionTokens
		case kernel.EvLimit:
			status = "limit"
		case kernel.EvToolCall:
			if path, ok := ev.Args["file_path"].(string); ok && path != "" && findTool(tools, ev.Name).NeedsPermission && !slices.Contains(files, path) {
				files = append(files, path)
			}
		}
		if tc.deps.OnChild != nil {
			tc.deps.OnChild(ev)
		}
	}
	emit(kernel.AgentEvent{Type: kernel.EvTurnStart, ID: newEventID()})
	emit(kernel.AgentEvent{Type: kernel.EvUser, Text: spec.Prompt})
	tokenBudget := Middleware{BeforeModel: func(*TurnState) Jump {
		if b.MaxRounds == 0 || b.MaxTokens > 0 && usage.PromptTokens+usage.CompletionTokens >= b.MaxTokens {
			status = "limit"
			return Summarize
		}
		return ""
	}}
	err = RunTurn(ctx, &history, TurnDeps{Provider: tc.deps.Provider, App: tc.deps.App, Tools: tools, Ask: tc.deps.Ask, child: true, MaxRounds: b.MaxRounds, OnEvent: emit, Middleware: []Middleware{tokenBudget}})
	final := ""
	for _, m := range slices.Backward(history) {
		if m.Role == "assistant" && m.Text() != "" {
			final = m.Text()
			break
		}
	}
	for line := range strings.SplitSeq(final, "\n") {
		if p, ok := strings.CutPrefix(line, "- "); ok && strings.TrimSpace(p) != "" && len(findings) < 10 {
			findings = append(findings, strings.TrimSpace(p))
		}
	}
	end := kernel.AgentEvent{Type: kernel.EvTurnEnd, Reason: kernel.TurnCompleted}
	summary := firstLine(final)
	switch {
	case parent.Err() != nil:
		status = "cancelled"
		end.Reason = kernel.TurnAborted
	case ctx.Err() != nil:
		status = "timeout"
		end.Reason = kernel.TurnAborted
	case err != nil:
		status = "error"
		end.Reason = kernel.TurnError
		end.Error = err.Error()
		summary = "子任务出错：" + err.Error()
	}
	emit(end)
	if summary == "" {
		summary = "（子任务未输出总结，状态 " + status + "）"
	}
	if runes := []rune(summary); len(runes) > 2000 {
		summary = string(runes[:2000])
	}
	out, _ := json.Marshal(map[string]any{"status": status, "summary": summary, "findings": findings, "files_touched": files, "effective_tools": available, "usage": map[string]int{"prompt_tokens": usage.PromptTokens, "completion_tokens": usage.CompletionTokens}})
	return summary + "\n" + string(out)
}

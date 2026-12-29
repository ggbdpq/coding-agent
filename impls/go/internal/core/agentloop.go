// 核心循环：一轮对话 = 往传入的 messages 推进，直到模型不再要工具。
// 不持有全局状态，方便测试与将来换壳（REPL/TUI/单发）。
// 注意：按分层规则 loop 不插件化（对齐 tcode Q4 决策）——它是这个项目的灵魂考点，
// 保持普通导出函数，接口化可替换但不进注册表。
package core

import (
	"context"
	"encoding/json"
	"fmt"
	"gcode/internal/kernel"
	"math"
	"slices"
	"strings"
	"time"
)

// MaxToolRounds 防失控：单轮对话最多允许的工具往返次数。
const MaxToolRounds = 40

// TurnDeps RunTurn 的依赖注入。
type TurnDeps struct {
	OnEvent, OnChild func(kernel.AgentEvent)
	OnMessage        func(kernel.ChatMessage)
	MaxRounds        int
	Ask              func(context.Context, PermissionRequest) PermissionDecision
	Middleware       []Middleware
	compactBudget    *int
	child            bool
	Provider         kernel.ChatClient
	Tools            []*kernel.ToolDef
	// App 白名单免确认（SkipPermission）所需的运行环境（config.allowWriteDirs）
	App *kernel.App
	// Check 权限闸门（needsPermission 的工具会被询问）；nil 视为全部放行
	Check func(toolName, preview string) bool
	// OnText 正文增量回调
	OnText func(delta string)
	// OnUsage token 用量回调（provider 每次补全触发；turn 层转成 usage 事件）
	OnUsage func(usage kernel.Usage)
	// OnToolCall 工具开始执行前回调（带模型的调用 id，事件流的 tool_call 源头）
	OnToolCall func(callID, name string, args map[string]any)
	// OnToolResult 工具执行完回调（含拒绝与耗时）
	OnToolResult func(callID, name, result string, ms int64)
}

func (d TurnDeps) emit(e kernel.AgentEvent) {
	if d.OnEvent != nil {
		d.OnEvent(e)
	}
}

// RunTurn 的所有消息出口都先写入历史，再向壳发送可观察的事件。
func RunTurn(ctx context.Context, messages *[]kernel.ChatMessage, d TurnDeps) error {
	if d.MaxRounds <= 0 {
		d.MaxRounds = MaxToolRounds
	}
	if d.compactBudget == nil {
		budget := 2
		d.compactBudget = &budget
	}
	state := &TurnState{Context: ctx, App: d.App, Messages: messages, Emit: d.emit}
	push := func(m kernel.ChatMessage) {
		*messages = append(*messages, m)
		if d.OnMessage != nil {
			d.OnMessage(m)
		}
	}
	repair := func() {
		n := len(*messages)
		for _, m := range FixDanglingToolCalls(*messages)[n:] {
			push(m)
		}
	}
	defer repair()
	opts := kernel.ChatOptions{
		Tools: kernel.ToolSchemas(d.Tools),
		OnText: func(delta string) {
			d.emit(kernel.AgentEvent{Type: kernel.EvTextDelta, Delta: delta})
			if d.OnText != nil {
				d.OnText(delta)
			}
		},
		OnUsage: func(u kernel.Usage) {
			d.emit(kernel.AgentEvent{Type: kernel.EvUsage, PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens})
			if d.OnUsage != nil {
				d.OnUsage(u)
			}
		},
	}
	summary := false
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !summary && state.ModelCalls >= d.MaxRounds {
			d.emit(kernel.AgentEvent{Type: kernel.EvLimit, Kind: "model_calls", Limit: d.MaxRounds, Behavior: "summarize"})
			summary = true
		}
		if d.App != nil && d.App.Config != nil {
			at := "model_call"
			if state.ModelCalls == 0 {
				at = "turn_start"
			}
			view := *d.App
			view.Messages = *messages
			if d.child {
				view.Store = nil
			}
			err := govern(ctx, &view, d.compactBudget, at, d.emit)
			*messages = view.Messages
			if err != nil {
				return err
			}
		}
		jump := state.hooks(d.Middleware, nil)
		if jump == End {
			return nil
		}
		if jump == Summarize && !summary {
			summary = true
			continue
		}
		if summary {
			opts.Tools = nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		res, err := d.Provider.Chat(ctx, *messages, opts)
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		state.ModelCalls++
		push(res.Message)
		jump = state.hooks(d.Middleware, &res)
		if summary || jump == End {
			return nil
		}
		if jump == Summarize {
			repair()
			summary = true
			continue
		}
		if len(res.Message.ToolCalls) == 0 {
			return nil
		}
		for _, call := range res.Message.ToolCalls {
			if err := ctx.Err(); err != nil {
				return err
			}
			name := call.Function.Name
			tool := findTool(d.Tools, name)
			args, kind, detail, reply := checkArgs(tool, call.Function.Arguments, res.FinishReason)
			if tool == nil {
				kind = "unknown_tool"
				detail = fmt.Sprintf("未知工具 %s。可用工具：%s", name, toolNames(d.Tools))
				reply = "错误：" + detail
			}
			result := func(value string) {
				push(kernel.ChatMessage{Role: "tool", ToolCallID: call.ID, Content: kernel.StrPtr(value)})
			}
			if kind != "" {
				result(reply)
				d.emit(kernel.AgentEvent{Type: kernel.EvToolError, CallID: call.ID, Name: name, Kind: kind, Detail: detail})
				continue
			}
			outcome := d.invoke(state, ToolInvocation{Call: call, Tool: tool, Args: args})
			if outcome.Denied && ctx.Err() != nil {
				return ctx.Err()
			}
			result(outcome.Content)
			output := outcome.Content
			if outcome.Denied {
				output = "（用户已拒绝）"
			}
			d.emit(kernel.AgentEvent{Type: kernel.EvToolResult, CallID: call.ID, Name: name, Summary: firstLine(output), Output: output, Ms: int(outcome.Ms)})
			if d.OnToolResult != nil {
				d.OnToolResult(call.ID, name, output, outcome.Ms)
			}
		}
	}
}

func (d TurnDeps) invoke(s *TurnState, c ToolInvocation) ToolOutcome {
	if d.App != nil && d.App.PlanMode != nil && d.App.PlanMode.Value && c.Tool.NeedsPermission {
		return ToolOutcome{Content: "当前处于 Plan Mode（只读规划）：禁止执行写类操作。请继续只读探索，并输出一份分步计划；完成后告知用户用 /plan 切回普通模式执行。"}
	}
	next := func() ToolOutcome {
		d.emit(kernel.AgentEvent{Type: kernel.EvToolCall, CallID: c.Call.ID, Name: c.Tool.Name, Args: c.Args})
		if d.OnToolCall != nil {
			d.OnToolCall(c.Call.ID, c.Tool.Name, c.Args)
		}
		if !d.permit(s.Context, c.Tool, c.Args) || s.Context.Err() != nil {
			return ToolOutcome{Denied: true, Content: "用户拒绝了本次操作。请询问用户怎么办，或换一种方式；不要未经允许重试同样的操作。"}
		}
		start := time.Now()
		s.ToolCalls++
		ctx := context.WithValue(s.Context, toolContextKey{}, toolContext{deps: d, id: c.Call.ID})
		return ToolOutcome{Content: c.Tool.Run(ctx, c.Args), Ms: time.Since(start).Milliseconds()}
	}
	for _, mw := range slices.Backward(d.Middleware) {
		if mw.WrapToolCall != nil {
			inner := next
			next = func() ToolOutcome { return mw.WrapToolCall(s, c, inner) }
		}
	}
	return next()
}

func checkArgs(t *kernel.ToolDef, raw, finish string) (args map[string]any, kind, detail, reply string) {
	if t == nil {
		return
	}
	required, _ := t.Parameters["required"].([]string)
	if fields, ok := t.Parameters["required"].([]any); ok {
		for _, f := range fields {
			if name, ok := f.(string); ok {
				required = append(required, name)
			}
		}
	}
	switch {
	case finish == "length":
		kind, detail = "truncated_args", "模型响应因 max_tokens 被截断，工具参数不完整"
	case json.Unmarshal([]byte(raw), &args) != nil || args == nil:
		kind, detail = "invalid_args", "参数必须是合法的 JSON 对象"
	default:
		props, _ := t.Parameters["properties"].(map[string]any)
		for _, k := range required {
			v, ok := args[k]
			if !ok {
				kind, detail = "schema_mismatch", "缺少必需字段："+k
				break
			}
			prop, _ := props[k].(map[string]any)
			typ, _ := prop["type"].(string)
			valid := true
			switch typ {
			case "string":
				_, valid = v.(string)
			case "number":
				_, valid = v.(float64)
			case "integer":
				n, ok := v.(float64)
				valid = ok && math.Trunc(n) == n
			case "boolean":
				_, valid = v.(bool)
			case "array":
				_, valid = v.([]any)
			case "object":
				_, valid = v.(map[string]any)
			}
			if !valid {
				kind, detail = "schema_mismatch", "必需字段 "+k+" 应为 "+typ+" 类型"
				break
			}
		}
	}
	if kind != "" {
		if len(required) == 0 {
			required = []string{"（无）"}
		}
		if raw == "" {
			raw = "（空）"
		}
		if r := []rune(raw); len(r) > 200 {
			raw = string(r[:200]) + "…"
		}
		reply = fmt.Sprintf("工具 %s 未执行：参数校验失败（%s：%s）。原始参数（前 200 字符）：%s。必需字段：%s。请重新生成完整、合法的参数后重试。", t.Name, kind, detail, raw, strings.Join(required, "、"))
	}
	return
}

func findTool(tools []*kernel.ToolDef, name string) *kernel.ToolDef {
	for _, t := range tools {
		if t.Name == name {
			return t
		}
	}

	return nil
}

func toolNames(tools []*kernel.ToolDef) string {
	names := make([]string, 0, len(tools))
	for _, t := range tools {
		names = append(names, t.Name)
	}

	return strings.Join(names, ", ")
}

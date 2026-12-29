// 一轮用户输入的完整编排：治理（compact→trim 兜底）→ 入列 → 工具循环 → 断尾修复 → 会话落盘。
// 所有壳共用这里，保证治理/落盘/修复语义全项目只有一份。
// v1 事件模型：turn 是唯一生产者，通过 Emit 发出规范 AgentEvent（kernel/types），
// 壳只订阅不拼装——加功能=加事件类型，不动消费端接口。
package core

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"gcode/internal/kernel"
)

// TurnHooks 壳侧回调。
type TurnHooks struct {
	Ask        func(context.Context, PermissionRequest) PermissionDecision
	ExtraTools []*kernel.ToolDef
	Middleware []Middleware
	EmitChild  func(kernel.AgentEvent)
	// Check 权限闸门（needsPermission 的工具会被询问）；nil 视为全部放行
	Check func(toolName, preview string) bool
	// Emit 规范事件出口：壳渲染（REPL 直写）、审计与测试断言都消费它
	Emit func(ev kernel.AgentEvent)
}

// RunUserTurn 执行一轮用户输入；出错/中止时先修复断尾再落盘、发 turn_end 终态，
// 然后把错误交回壳展示（壳区分中止与出错）。
func RunUserTurn(ctx context.Context, app *kernel.App, line string, hooks TurnHooks) error {
	emit := func(ev kernel.AgentEvent) {
		if hooks.Emit != nil {
			hooks.Emit(ev)
		}
	}

	budget := 2
	err := govern(ctx, app, &budget, "turn_start", emit)
	emit(kernel.AgentEvent{Type: kernel.EvTurnStart, ID: newEventID()})
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		user := kernel.ChatMessage{Role: "user", Content: kernel.StrPtr(line)}
		app.Messages = append(app.Messages, user)
		app.Store.Append(user)
		emit(kernel.AgentEvent{Type: kernel.EvUser, Text: line})
		err = RunTurn(ctx, &app.Messages, TurnDeps{
			Provider: app.Provider, Tools: append(app.Registry.Tools(), hooks.ExtraTools...), App: app,
			Check: hooks.Check, Ask: hooks.Ask, OnEvent: emit, OnChild: hooks.EmitChild,
			OnMessage: app.Store.Append, Middleware: hooks.Middleware, MaxRounds: app.Config.MaxToolRounds,
			compactBudget: &budget,
		})
	}
	end := kernel.AgentEvent{Type: kernel.EvTurnEnd, Reason: kernel.TurnCompleted}
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
			end.Reason = kernel.TurnAborted
		} else {
			end.Reason = kernel.TurnError
			end.Error = err.Error()
		}
	}
	emit(end)
	return err
}

// FixDanglingToolCalls 只按相邻的一组调用配对，历史重复 id 不构成结果。
func FixDanglingToolCalls(messages []kernel.ChatMessage) []kernel.ChatMessage {
	n := len(messages)
	for n > 0 && messages[n-1].Role == "tool" {
		n--
	}
	if n == 0 || messages[n-1].Role != "assistant" {
		return messages
	}
	for _, call := range messages[n-1].ToolCalls {
		answered := false
		for _, m := range messages[n:] {
			if m.ToolCallID == call.ID {
				answered = true
				break
			}
		}
		if !answered {
			messages = append(messages, kernel.ChatMessage{Role: "tool", ToolCallID: call.ID, Content: kernel.StrPtr("（用户中止，未执行）")})
		}
	}
	return messages
}
func fixDanglingToolCalls(messages []kernel.ChatMessage) []kernel.ChatMessage {
	return FixDanglingToolCalls(messages)
}

// firstLine 取文本首行（tool_result 摘要）。
func firstLine(s string) string {
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			return s[:i]
		}
	}

	return s
}

// newEventID 生成 uuid v4 形状的事件 id（crypto/rand，无第三方依赖）。
func newEventID() string {
	var b [16]byte

	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // variant 10
	h := hex.EncodeToString(b[:])

	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

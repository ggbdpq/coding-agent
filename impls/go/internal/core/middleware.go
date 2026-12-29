package core

import (
	"context"
	"errors"
	"fmt"
	"gcode/internal/kernel"
	"slices"
	"strings"
)

type Jump string

const (
	End       Jump = "end"
	Summarize Jump = "summarize"
)

type TurnState struct {
	Context               context.Context
	App                   *kernel.App
	Messages              *[]kernel.ChatMessage
	ModelCalls, ToolCalls int
	Emit                  func(kernel.AgentEvent)
}
type ToolInvocation struct {
	Call kernel.ToolCall
	Tool *kernel.ToolDef
	Args map[string]any
}
type ToolOutcome struct {
	Content string
	Denied  bool
	Ms      int64
}
type Middleware struct {
	BeforeModel  func(*TurnState) Jump
	AfterModel   func(*TurnState, kernel.CompletionResult) Jump
	WrapToolCall func(*TurnState, ToolInvocation, func() ToolOutcome) ToolOutcome
}

func (s *TurnState) hooks(chain []Middleware, res *kernel.CompletionResult) Jump {
	for _, mw := range chain {
		var jump Jump
		if res == nil && mw.BeforeModel != nil {
			jump = mw.BeforeModel(s)
		}
		if res != nil && mw.AfterModel != nil {
			jump = mw.AfterModel(s, *res)
		}
		if jump != "" {
			return jump
		}
	}
	return ""
}

type toolContextKey struct{}
type toolContext struct {
	deps TurnDeps
	id   string
}

func AppFromContext(ctx context.Context) *kernel.App {
	if ctx == nil {
		return nil
	}
	tc, _ := ctx.Value(toolContextKey{}).(toolContext)
	return tc.deps.App
}

var errCheckpoint = errors.New("压缩快照落盘失败")

// 快照追加成功后才发布新上下文。写入失败时调用方继续持有原始历史。
func replaceHistory(app *kernel.App, next []kernel.ChatMessage) error {
	if store, ok := app.Store.(interface {
		Checkpoint([]kernel.ChatMessage) error
	}); ok {
		if err := store.Checkpoint(next); err != nil {
			return fmt.Errorf("%w：%w", errCheckpoint, err)
		}
	}
	app.Messages = next
	return nil
}
func govern(ctx context.Context, app *kernel.App, budget *int, at string, emit func(kernel.AgentEvent)) error {
	limit := app.Config.ContextLimit
	threshold := limit * 4 / 5
	before := EstimateTokens(app.Messages)
	if limit <= 0 || before <= threshold || ctx.Err() != nil {
		return ctx.Err()
	}
	next := slices.Clone(app.Messages)
	count, seen := 0, 0
	for i := len(app.Messages) - 1; i >= 0; i-- {
		m := &next[i]
		if m.Role != "tool" {
			continue
		}
		seen++
		if seen <= 3 || m.Text() == "" || m.Text() == TrimPlaceholder || strings.HasPrefix(m.Text(), "[已清理：") {
			continue
		}
		m.Content = kernel.StrPtr(fmt.Sprintf("[已清理：工具输出 %d 字符，需要时重新读取]", contentLen(m.Content)))
		count++
	}
	if count > 0 {
		if err := replaceHistory(app, next); err != nil {
			return err
		}
		emit(kernel.AgentEvent{Type: kernel.EvContextEdit, At: at, Count: count, SavedTokens: max(0, before-EstimateTokens(app.Messages))})
		if EstimateTokens(app.Messages) <= threshold {
			return nil
		}
	}
	if *budget > 0 && len(app.Messages) > MinCompactMessages {
		*budget--
		if saved, err := CompactContext(app, CompactOpts{Ctx: ctx, ProtectUser: true, OnUsage: func(u kernel.Usage) {
			emit(kernel.AgentEvent{Type: kernel.EvUsage, PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens})
		}}); err == nil {
			emit(kernel.AgentEvent{Type: kernel.EvCompact, At: at, SavedTokens: saved})
			if EstimateTokens(app.Messages) <= threshold {
				return nil
			}
		} else if errors.Is(err, errCheckpoint) {
			return err
		}
	}
	if ctx.Err() == nil {
		next = slices.Clone(app.Messages)
		if cut := TrimContext(next, limit); cut > 0 {
			if err := replaceHistory(app, next); err != nil {
				return err
			}
			emit(kernel.AgentEvent{Type: kernel.EvTrimmed, At: at, Count: cut})
		}
	}
	return ctx.Err()
}

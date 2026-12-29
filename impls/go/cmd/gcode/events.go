package main

import (
	"encoding/json"
	"gcode/internal/kernel"
	"os"
	"time"
)

type eventLog struct {
	file    *os.File
	session string
	err     error
}

func openLog(path, session string) (*eventLog, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err == nil && info.Size() > 0 {
		var b [1]byte
		if _, err = f.ReadAt(b[:], info.Size()-1); err == nil && b[0] != '\n' {
			_, err = f.WriteString("\n")
		}
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return &eventLog{file: f, session: session}, nil
}

func (l *eventLog) append(ev kernel.AgentEvent) {
	if l == nil || l.err != nil {
		return
	}
	m := map[string]any{"type": ev.Type, "session_id": l.session, "ts": time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), "depth": ev.Depth, "parent_call_id": nil}
	if ev.ParentCallID != "" {
		m["parent_call_id"] = ev.ParentCallID
	}
	switch ev.Type {
	case kernel.EvTurnStart:
		m["id"] = ev.ID
	case kernel.EvUser:
		m["text"] = ev.Text
	case kernel.EvTextDelta:
		m["delta"] = ev.Delta
	case kernel.EvToolCall:
		m["call_id"], m["name"], m["args"] = ev.CallID, ev.Name, ev.Args
	case kernel.EvToolResult:
		m["call_id"], m["name"], m["summary"], m["output"], m["ms"] = ev.CallID, ev.Name, ev.Summary, ev.Output, ev.Ms
	case kernel.EvToolError:
		m["call_id"], m["name"], m["kind"], m["detail"] = ev.CallID, ev.Name, ev.Kind, ev.Detail
	case kernel.EvPermission:
		m["id"], m["tool"], m["preview"] = ev.ID, ev.Name, ev.Preview
	case kernel.EvLimit:
		m["kind"], m["limit"], m["behavior"] = ev.Kind, ev.Limit, ev.Behavior
	case kernel.EvCompact:
		m["at"], m["savedTokens"] = ev.At, ev.SavedTokens
	case kernel.EvContextEdit:
		m["strategy"] = "clear_tool_outputs"
		m["at"], m["cleared"], m["savedTokens"] = ev.At, ev.Count, ev.SavedTokens
	case kernel.EvTrimmed:
		m["at"], m["count"] = ev.At, ev.Count
	case kernel.EvUsage:
		m["prompt_tokens"], m["completion_tokens"] = ev.PromptTokens, ev.CompletionTokens
	case kernel.EvTurnEnd:
		m["reason"] = ev.Reason
		if ev.Error != "" {
			m["error"] = ev.Error
		}
	}
	l.err = json.NewEncoder(l.file).Encode(m)
}

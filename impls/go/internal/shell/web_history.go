package shell

import (
	"bufio"
	"bytes"
	"encoding/json"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// 复用 CLI 的 meta/message 格式。activity 供桌面逐事件还原，绝不把回放当成指令执行。
type webHistory struct {
	id, cwd, file, label, custom string
	modified                     int64
	messages                     []kernel.ChatMessage
	activity                     []map[string]any
	input, output                int
}

func (h *webHistory) title() string {
	if h.custom != "" {
		return h.custom
	}
	if h.label != "" {
		return h.label
	}
	return "新会话"
}

// 进程可能在消息和活动事件两次写入之间退出。只重建最后一轮缺失的部分，
// 保留已落盘的模型原始参数，不执行回放中的任何工具。
func (h *webHistory) recoverTurn(start int, persisted bool) {
	var tail []kernel.ChatMessage
	var answer *kernel.ChatMessage
	flush := func() {
		if answer != nil {
			tail = append(tail, *answer)
			answer = nil
		}
	}
	for _, e := range h.activity[start:] {
		switch e["type"] {
		case "user":
			flush()
			tail = append(tail, kernel.ChatMessage{Role: "user", Content: kernel.StrPtr(webText(e, "text"))})
		case "text", "tool_call":
			if answer == nil {
				answer = &kernel.ChatMessage{Role: "assistant"}
			}
			if e["type"] == "text" {
				answer.Content = kernel.StrPtr(answer.Text() + webText(e, "delta"))
				continue
			}
			args, _ := json.Marshal(e["args"])
			answer.ToolCalls = append(answer.ToolCalls, kernel.ToolCall{ID: webText(e, "call_id"), Type: "function", Function: kernel.ToolCallFunction{Name: webText(e, "name"), Arguments: string(args)}})
		case "tool_result":
			flush()
			tail = append(tail, kernel.ChatMessage{Role: "tool", ToolCallID: webText(e, "call_id"), Content: kernel.StrPtr(webText(e, "output"))})
		}
	}
	flush()
	if len(tail) == 0 || tail[0].Role != "user" {
		return
	}
	if persisted {
		for i := len(h.messages) - 1; i >= 0; i-- {
			if h.messages[i].Role == "user" {
				if h.messages[i].Text() != tail[0].Text() {
					return
				}
				if n := len(h.messages) - i; n < len(tail) {
					h.messages = append(h.messages, tail[n:]...)
				}
				return
			}
		}
	}
	h.messages = append(h.messages, tail...)
}
func (h *webHistory) usage() map[string]int {
	return map[string]int{"prompt_tokens": h.input, "completion_tokens": h.output}
}

const (
	sessionTitleField = "title"
	archiveField      = "archived"
	pinField          = "pinned"
)

func (s *webServer) sessionSummary(h *webHistory, preview bool) map[string]any {
	item := map[string]any{"id": h.id, sessionTitleField: h.title(), "mtime": h.modified}
	if !preview {
		item["cwd"], item["label"], item["usage"] = h.cwd, h.label, h.usage()
	}

	key := h.cwd + "\x00" + h.id
	if s.archivedSessions.ids[key] {
		item[archiveField] = true
	}

	if s.pinnedSessions.ids[key] {
		item[pinField] = true
	}

	return item
}

func webInt(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return 0
}
func (h *webHistory) add(e map[string]any) {
	h.activity = append(h.activity, e)
	switch e["type"] {
	case "user":
		if h.label == "" {
			h.label = kernel.Ellipsis(webText(e, "text"), 100)
		}
	case "usage":
		h.input += webInt(e["prompt_tokens"])
		h.output += webInt(e["completion_tokens"])
	case "tool_result":
		if e["name"] == "task" {
			var result struct {
				Usage struct {
					Input  int `json:"prompt_tokens"`
					Output int `json:"completion_tokens"`
				}
			}
			raw := webText(e, "output")
			if json.Unmarshal([]byte(raw[strings.LastIndexByte(raw, '\n')+1:]), &result) == nil {
				h.input += result.Usage.Input
				h.output += result.Usage.Output
			}
		}
	}
}

type webStore struct {
	kernel.SessionStoreLike
	server *webServer
}

func (w *webStore) CurrentID() string { return w.server.sessionID }
func (s *webServer) current() *webHistory {
	return s.history[s.app.Config.Workspace+"\x00"+s.sessionID]
}
func (w *webStore) Checkpoint(messages []kernel.ChatMessage) error {
	s := w.server
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.current()
	var next []kernel.ChatMessage
	for _, m := range messages {
		if m.Role != "system" {
			next = append(next, m)
		}
	}
	if err := s.record(h, map[string]any{"type": "context_checkpoint", "messages": next}); err != nil {
		return err
	}
	h.messages = next
	return nil
}
func (w *webStore) Append(m kernel.ChatMessage) {
	s := w.server
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.current()
	h.messages = append(h.messages, m)
	s.record(h, map[string]any{"type": "message", "message": m})
}

func (s *webServer) record(h *webHistory, row map[string]any) error {
	data, err := json.Marshal(row)
	if err == nil {
		var f *os.File
		f, err = os.OpenFile(h.file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err == nil {
			_, err = f.Write(append(data, '\n'))
			closeErr := f.Close()
			if err == nil {
				err = closeErr
			}
		}
	}
	if err != nil {
		s.storageError = "本地会话保存失败，请检查数据目录的空间和权限"
		return err
	}
	h.modified = time.Now().UnixMilli()
	return nil
}

func (s *webServer) readHistories() {
	dir := filepath.Join(s.app.Config.GocodeDir, "sessions")
	if os.MkdirAll(dir, 0700) != nil {
		s.storageError = "无法创建会话目录"
		return
	}
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !strings.HasSuffix(entry.Name(), ".jsonl") {
			continue
		}
		file := filepath.Join(dir, entry.Name())
		f, err := os.Open(file)
		if err != nil {
			continue
		}
		h := &webHistory{file: file, id: entry.Name()}
		persisted := false
		restored := ""
		start := -1
		scan := bufio.NewScanner(f)
		scan.Buffer(nil, 32<<20)
		for scan.Scan() {
			var row struct {
				Type, SessionID, Cwd, Title string
				RestoredTurnID              string
				Message                     kernel.ChatMessage
				Messages                    []kernel.ChatMessage
				Event                       map[string]any
			}
			if json.Unmarshal(scan.Bytes(), &row) != nil {
				continue
			}
			switch row.Type {
			case "meta":
				h.cwd = row.Cwd
				restored = row.RestoredTurnID
				if validQueueID.MatchString(strings.TrimSuffix(row.SessionID, ".jsonl")) {
					h.id = row.SessionID
				}
			case "title":
				h.custom = row.Title
			case "context_checkpoint":
				h.messages = nil
				for _, m := range row.Messages {
					if m.Role != "system" {
						h.messages = append(h.messages, m)
					}
				}
			case "message":
				if row.Message.Role != "system" {
					if row.Message.Role == "user" && start >= 0 {
						persisted = true
					}
					h.messages = append(h.messages, row.Message)
					if row.Message.Role == "user" && h.label == "" {
						h.label = kernel.Ellipsis(row.Message.Text(), 100)
					}
				}
			case "activity":
				if row.Event != nil {
					switch row.Event["type"] {
					case "turn_start":
						start = len(h.activity)
						persisted = restored != "" && row.Event["id"] == restored
					case "turn_end":
						start = -1
					}
					h.add(row.Event)
				}
			}
		}
		f.Close()
		// 续写文件的首条模型消息可能是摘要，导航标题仍取活动流中的原始输入。
		for _, e := range h.activity {
			if e["type"] == "user" {
				h.label = kernel.Ellipsis(webText(e, "text"), 100)
				break
			}
		}
		if scan.Err() != nil || !filepath.IsAbs(h.cwd) || h.label == "" {
			continue
		}
		if info, err := entry.Info(); err == nil {
			h.modified = info.ModTime().UnixMilli()
		}
		if start >= 0 {
			h.recoverTurn(start, persisted)
		}
		key := h.cwd + "\x00" + h.id
		if old := s.history[key]; old == nil || old.modified <= h.modified {
			s.history[key] = h
		}
	}
}

// 固定与归档独立保存。索引损坏时 ids 保持 nil，避免覆盖原文件。
type sessionFlag struct {
	field, file string
	ids         map[string]bool
}

func (s *webServer) readSessionFlag(field string) sessionFlag {
	flag := sessionFlag{field: field, file: filepath.Join(s.app.Config.GocodeDir, "sessions", field+".json")}
	data, err := os.ReadFile(flag.file)
	index := map[string]bool{}

	if os.IsNotExist(err) || (err == nil && json.Unmarshal(data, &index) == nil && index != nil) {
		flag.ids = index
	}

	return flag
}

func (s *webServer) titles() map[string]string {
	titles := map[string]string{}
	file := filepath.Join(s.app.Config.GocodeDir, "sessions", "titles.json")
	if data, err := os.ReadFile(file); err == nil && json.Unmarshal(data, &titles) == nil && titles != nil {
		for k, h := range s.history {
			if name := titles[k]; name != "" {
				h.custom = name
			} else if titles[h.id] != "" {
				h.custom = titles[h.id]
			}
		}
		return titles
	}
	return map[string]string{}
}
func (s *webServer) histories() []*webHistory {
	all := make([]*webHistory, 0, len(s.history))
	for _, h := range s.history {
		all = append(all, h)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].modified == all[j].modified {
			return all[i].id > all[j].id
		}
		return all[i].modified > all[j].modified
	})
	return all
}
func (s *webServer) recent(cwd string) *webHistory {
	for _, h := range s.histories() {
		if h.cwd == cwd && h.label != "" && !s.archivedSessions.ids[cwd+"\x00"+h.id] {
			return h
		}
	}
	return nil
}

// 恢复时保留旧日志。只有新日志完整写入且项目配置保存成功才切换活动会话。
func (s *webServer) publishHistory(cwd string, source *webHistory) (*webHistory, error) {
	name := time.Now().UTC().Format("2006-01-02T15-04-05-000000000Z") + "-" + webID() + ".jsonl"
	h := &webHistory{id: name, cwd: cwd}
	if source != nil {
		*h = *source
		h.messages = core.FixDanglingToolCalls(slices.Clone(source.messages))
	}
	h.modified = time.Now().UnixMilli()
	h.file = filepath.Join(s.app.Config.GocodeDir, "sessions", name)
	meta := map[string]any{"type": "meta", "sessionId": h.id, "cwd": cwd, "ts": h.modified, "model": s.app.Config.Model}
	for i := len(h.activity) - 1; i >= 0; i-- {
		if h.activity[i]["type"] == "turn_start" {
			meta["restoredTurnId"] = h.activity[i]["id"]
			break
		}
	}
	var data bytes.Buffer
	enc := json.NewEncoder(&data)
	if err := enc.Encode(meta); err != nil {
		return nil, err
	}
	for _, m := range h.messages {
		if err := enc.Encode(map[string]any{"type": "message", "message": m}); err != nil {
			return nil, err
		}
	}
	for _, event := range h.activity {
		if err := enc.Encode(map[string]any{"type": "activity", "event": event}); err != nil {
			return nil, err
		}
	}
	return h, webWrite(h.file, data.Bytes())
}
func (s *webServer) activateEmpty() {
	s.useHistory(&webHistory{id: webID(), cwd: s.app.Config.Workspace})
}
func (s *webServer) activate(source *webHistory) error {
	if s.app.Config.Workspace == "" {
		s.activateEmpty()
		return nil
	}
	h, err := s.publishHistory(s.app.Config.Workspace, source)
	if err != nil {
		return err
	}
	s.useHistory(h)
	return nil
}
func (s *webServer) useHistory(h *webHistory) {
	c := s.app.Config
	s.history[h.cwd+"\x00"+h.id] = h
	s.sessionID = h.id
	s.yolo = c.Approval == "never"
	s.plan = false
	s.app.Yolo.Value = s.yolo
	s.app.PlanMode.Value = false
	s.app.Grants = nil
	s.app.Journal = nil
	s.loadJournal()
	s.status = "idle"
	s.turnID = nil
	s.receipt = nil
	s.app.Messages = []kernel.ChatMessage{{Role: "system", Content: kernel.StrPtr("")}}
	s.app.Messages = append(s.app.Messages, h.messages...)
	for _, e := range h.activity {
		s.seq = max(s.seq, int64(webInt(e["seq"])))
		switch e["type"] {
		case "turn_start":
			s.turnID = e["id"]
			s.status = "running"
		case "turn_end":
			s.status = webText(e, "reason")
		}
	}
	if s.status == "running" {
		s.status = "aborted"
		s.event(map[string]any{"type": "turn_end", "reason": "aborted", "error": "服务重启，上轮执行已中断"})
	}
}
func (s *webServer) search(path string, b map[string]any) (int, any) {
	query, ok := b["query"].(string)
	if path != "usage" && (!ok || stringLength(query) > 200) {
		return webError(400, "搜索内容须为不超过 200 个字符的文本")
	}
	needle := strings.ToLower(strings.TrimSpace(query))
	projects := map[string]bool{}
	count, input, output := 0, 0, 0
	matches := []any{}
	s.titles()
	for _, h := range s.histories() {
		if h.label == "" {
			continue
		}
		count++
		projects[h.cwd] = true
		input += h.input
		output += h.output
		if path == "usage" || needle == "" {
			continue
		}
		texts := []string{h.title()}
		var stream strings.Builder
		for _, event := range h.activity {
			if event["type"] == "text" {
				stream.WriteString(webText(event, "delta"))
				continue
			}
			if stream.Len() > 0 {
				texts = append(texts, stream.String())
				stream.Reset()
			}
			if event["type"] == "user" {
				texts = append(texts, webText(event, "text"))
			}
		}
		if stream.Len() > 0 {
			texts = append(texts, stream.String())
		}
		for _, m := range h.messages {
			if m.Role == "user" || m.Role == "assistant" {
				texts = append(texts, m.Text())
			}
		}
		for _, text := range texts {
			pos := strings.Index(strings.ToLower(text), needle)
			if pos < 0 {
				continue
			}
			if len(matches) == 50 {
				return 200, map[string]any{"sessions": matches, "truncated": true}
			}
			chars := []rune(text)
			index := len([]rune(strings.ToLower(text)[:pos]))
			excerpt := string(chars[max(0, index-50):min(len(chars), index+150)])
			matches = append(matches, map[string]any{"id": h.id, "cwd": h.cwd, "title": h.title(), "mtime": h.modified, "excerpt": strings.Join(strings.Fields(excerpt), " "), "available": webDirectory(h.cwd) != "", "archived": slices.Contains(webStrings(s.config["archivedProjects"]), h.cwd)})
			break
		}
	}
	if path == "usage" {
		return 200, map[string]any{"sessions": count, "projects": len(projects), "inputTokens": input, "outputTokens": output, "totalTokens": input + output}
	}
	return 200, map[string]any{"sessions": matches, "truncated": false}
}

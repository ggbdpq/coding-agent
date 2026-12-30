package shell

import (
	"context"
	"encoding/json"
	"fmt"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

func (s *webServer) manage(path string, b map[string]any) (int, any) {
	cwd := s.app.Config.Workspace
	id := webText(b, "id")
	if strings.HasPrefix(path, "session/") && !s.ready() {
		return webError(409, "请先配置模型与项目")
	}
	switch path {
	case "config", "workspace":
		if path == "workspace" {
			b = map[string]any{"workspace": b["workspace"]}
		}
		patch, err := s.configPatch(b)
		if err != nil {
			return webError(400, err.Error())
		}
		if err = s.save(patch); err != nil {
			return webError(500, "配置保存失败")
		}
	case "projects/archive", "projects/remove":
		directory := webText(b, "workspace")
		archived, ok := b["archived"].(bool)
		if !filepath.IsAbs(directory) || (path == "projects/archive" && !ok) {
			return webError(400, "项目须为绝对路径，归档状态须为布尔值")
		}
		if real := webDirectory(directory); real != "" {
			directory = real
		} else {
			directory = filepath.Clean(directory)
		}
		if directory == cwd && (archived || path == "projects/remove") {
			return webError(409, "请先切换项目")
		}
		if directory != cwd && !slices.Contains(webStrings(s.config["projects"]), directory) && !slices.Contains(webStrings(s.config["archivedProjects"]), directory) {
			return webError(400, "该项目不在当前项目列表中")
		}
		if err := s.save(s.projectPatch(directory, path, archived)); err != nil {
			return webError(500, "保存项目失败")
		}
	case "workspace/pick":
		return s.pick()
	case "session/new":
		if err := s.activate(nil); err != nil {
			return webError(500, "创建会话失败")
		}
	case "session/select":
		target := cwd
		if _, ok := b["workspace"]; ok {
			target = webDirectory(webText(b, "workspace"))
		}
		h := s.history[target+"\x00"+id]
		if h == nil || target == "" || h.cwd != target {
			return webError(400, "项目不可用或该项目中没有这个会话")
		}
		if target != cwd {
			if err := s.saveSettings(s.projectPatch(target, "workspace", false), h); err != nil {
				return webError(500, "保存项目失败")
			}
		} else if err := s.activate(h); err != nil {
			return webError(500, "恢复会话失败")
		}
	case "session/rename", "session/archive", "session/pin":
		return s.editSession(path, id, b)
	case "yolo":
		v, ok := b["value"].(bool)
		if !ok {
			return webError(400, "权限值须为布尔值")
		}
		s.yolo = v
		s.app.Yolo.Value = v
	case "command":
		return s.command(webText(b, "line"))
	}

	return s.changed()
}

func (s *webServer) editSession(path, id string, b map[string]any) (int, any) {
	h := s.sessionForEdit(b, id)
	if h == nil {
		return webError(400, "项目不可用或该项目中没有这个会话")
	}

	key := h.cwd + "\x00" + h.id

	switch path {
	case "session/pin":
		return s.setSessionFlag(&s.pinnedSessions, key, b)
	case "session/archive":
		return s.setSessionFlag(&s.archivedSessions, key, b)
	}

	title := webText(b, sessionTitleField)
	if strings.TrimSpace(title) == "" || stringLength(title) > 100 {
		return webError(400, "无效的会话或标题")
	}

	names := s.titles()
	names[key] = strings.TrimSpace(title)

	data, err := json.Marshal(names)
	if err != nil || webWrite(filepath.Join(s.app.Config.GocodeDir, "sessions", "titles.json"), data) != nil {
		return webError(500, "会话标题保存失败")
	}

	h.custom = strings.TrimSpace(title)

	return s.changed()
}

// 元数据操作只允许当前项目或侧栏有摘要的项目，不借用 select 激活它。
func (s *webServer) sessionForEdit(b map[string]any, id string) *webHistory {
	cwd := s.app.Config.Workspace
	target := cwd

	if _, ok := b["workspace"]; ok {
		target = webText(b, "workspace")
	}

	if target != cwd && (!s.app.Config.Desktop || !slices.Contains(webStrings(s.config["projects"]), target) ||
		slices.Contains(webStrings(s.config["archivedProjects"]), target) || webDirectory(target) == "") {
		return nil
	}

	h := s.history[target+"\x00"+id]
	if id == "" || h == nil || h.cwd != target || (h.label == "" && h != s.current()) {
		return nil
	}

	return h
}

func (s *webServer) setSessionFlag(flag *sessionFlag, key string, b map[string]any) (int, any) {
	if !s.app.Config.Desktop {
		return webError(404, "未知会话操作")
	}

	enabled, ok := b[flag.field].(bool)
	if !ok {
		return webError(400, "会话标记须为布尔值")
	}

	if flag.ids == nil {
		return webError(500, "会话标记索引不可用")
	}

	next := maps.Clone(flag.ids)
	if enabled {
		next[key] = true
	} else {
		delete(next, key)
	}

	data, err := json.Marshal(next)
	if err != nil || webWrite(flag.file, data) != nil {
		return webError(500, "会话标记保存失败")
	}

	flag.ids = next

	return s.changed()
}

func (s *webServer) memory(method, path string, b map[string]any) (int, any) {
	file := filepath.Join(s.app.Config.GocodeDir, "memory.md")
	if method == "GET" {
		data, err := os.ReadFile(file)
		if err != nil && !os.IsNotExist(err) {
			return webError(500, "读取记忆失败")
		}
		return 200, map[string]any{"content": string(data)}
	}
	if s.busy {
		return webError(409, "任务运行期间不能修改长期记忆")
	}
	content, ok := b["content"].(string)
	if path == "memory/clear" {
		content = ""
		ok = true
	}
	if !ok || len(content) > 256*1024 {
		return webError(400, "记忆内容须为不超过 256KB 的文本")
	}
	var err error
	if content == "" {
		err = os.Remove(file)
		if os.IsNotExist(err) {
			err = nil
		}
	} else {
		err = webWrite(file, []byte(content))
	}
	if err != nil {
		return webError(500, "保存记忆失败")
	}
	return webOK()
}

var webANSI = regexp.MustCompile("\x1b\\[[0-9;]*m")

func (s *webServer) command(line string) (int, any) {
	parts := strings.Fields(strings.TrimPrefix(strings.TrimSpace(line), "/"))
	if len(parts) == 0 {
		return webError(404, "未知命令")
	}
	name := parts[0]
	var cmd *kernel.CommandDef
	for _, item := range s.app.Registry.Commands() {
		if item.Name == name {
			cmd = item
			break
		}
	}
	if cmd == nil {
		return webError(404, "未知命令 /"+name+"，/help 查看可用命令")
	}
	if s.app.Config.Workspace == "" && (name == "init" || name == "compact") {
		return webError(409, "请先选择工作区")
	}
	var output strings.Builder
	s.busy = true
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	s.abort = cancel
	s.sendState()
	var outcome kernel.CommandOutcome
	switch name {
	case "new":
		if err := s.activate(nil); err != nil {
			s.abort = nil
			s.busy = false
			s.sendState()
			return webError(500, "创建会话失败")
		}
		output.WriteString("已开新会话，上下文已清空。")
	case "resume", "sessions":
		output.WriteString("请使用左侧当前项目的会话列表查看和恢复历史")
	case "compact":
		s.mu.Unlock()
		saved, err := core.CompactContext(s.app, core.CompactOpts{Ctx: ctx, OnUsage: func(u kernel.Usage) {
			s.bridge(kernel.AgentEvent{Type: kernel.EvUsage, PromptTokens: u.PromptTokens, CompletionTokens: u.CompletionTokens})
		}})
		s.mu.Lock()
		if ctx.Err() != nil {
			output.WriteString("压缩未执行：aborted（用户已停止）")
		} else if err != nil {
			fmt.Fprintf(&output, "压缩未执行：%s", err)
		} else {
			fmt.Fprintf(&output, "已压缩：替换为任务摘要，节省约 %d tokens 的上下文预算。", saved)
		}
	default:
		s.app.Output = &output
		outcome = cmd.Run(s.app, parts[1:])
		s.app.Output = nil
	}
	s.yolo = s.app.Yolo.Value
	s.plan = s.app.PlanMode.Value
	result := s.safe(strings.TrimSpace(webANSI.ReplaceAllString(output.String(), "")))
	s.event(map[string]any{"type": "command", "output": result})
	s.busy = false
	s.abort = nil
	s.sendState()
	if outcome.Exit && s.shutdown != nil {
		// 让本次命令回复和最后的状态帧先发出，只停止这个 Web 实例。
		time.AfterFunc(200*time.Millisecond, s.shutdown)
	}
	return 200, map[string]any{"output": result, "exit": outcome.Exit, "reset": name == "new", "yolo": s.yolo, "state": s.snapshot()}
}

func (s *webServer) pick() (int, any) {
	if s.picker {
		return webError(409, "目录选择器正在运行")
	}
	s.picker = true
	s.mu.Unlock()
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.CommandContext(s.ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-STA", "-Command",
			"[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq 'OK'){$d.SelectedPath}")
	case "darwin":
		cmd = exec.CommandContext(s.ctx, "/usr/bin/osascript", "-e", "POSIX path of (choose folder)")
	default:
		cmd = exec.CommandContext(s.ctx, "/usr/bin/zenity", "--file-selection", "--directory")
	}
	core.PrepareCommand(cmd)
	data, err := cmd.Output()
	s.mu.Lock()
	s.picker = false
	if err != nil {
		return webError(500, "无法打开项目选择器")
	}
	var selected any
	if dir := webDirectory(strings.TrimSpace(string(data))); dir != "" {
		selected = dir
	}
	return 200, map[string]any{"workspace": selected}
}

// Hook 仅运行用户在配置中明确保存的项目命令。只保留末尾输出，停止时回收进程树。
type hookTail []byte

func (b *hookTail) Write(p []byte) (int, error) {
	*b = append(*b, p...)
	if n := len(*b); n > 8000 {
		*b = (*b)[n-8000:]
	}
	return len(p), nil
}
func (s *webServer) hook(parent context.Context, command, event, status string) bool {
	if command == "" {
		return true
	}
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	cmd := hookCommand(ctx, command)
	cmd.Dir = s.app.Config.Workspace
	cmd.Env = cmd.Environ()
	for _, prefix := range []string{"GCODE_", "TCODE_"} {
		cmd.Env = append(cmd.Env, prefix+"HOOK_EVENT="+event, prefix+"HOOK_STATUS="+status, prefix+"HOOK_CWD="+cmd.Dir)
	}
	var tail hookTail
	cmd.Stdout = &tail
	cmd.Stderr = &tail
	err := cmd.Run()
	out := []rune(strings.TrimSpace(string(tail)))
	text := string(out[max(0, len(out)-2000):])
	if err != nil || text != "" {
		label := "轮开始钩子"
		if event == "afterTurn" {
			label = "轮结束钩子"
		}
		if parent.Err() != nil {
			label += "已停止"
		} else if err != nil {
			label += "执行失败：" + err.Error()
		} else {
			label += "输出："
		}
		s.mu.Lock()
		s.event(map[string]any{"type": "command", "output": s.safe(strings.TrimSpace(label + "\n" + text))})
		s.mu.Unlock()
	}
	return err == nil
}

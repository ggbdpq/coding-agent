package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"gcode/internal/core"
	"gcode/internal/kernel"
)

const gitLimit = 2 << 20

type gitOutput struct{ strings.Builder }

func (b *gitOutput) Write(p []byte) (int, error) {
	if b.Len()+len(p) > gitLimit {
		return 0, errors.New("Git 输出过大")
	}
	return b.Builder.Write(p)
}
func runGit(dir string, args ...string) (string, error) {
	if dir == "" || !filepath.IsAbs(dir) {
		return "", errors.New("请先选择项目")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "core.quotepath=false", "--literal-pathspecs"}, args...)...)
	core.PrepareCommand(cmd)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0", "GIT_PAGER=cat", "GIT_TERMINAL_PROMPT=0")
	var out, stderr gitOutput
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 && slices.Contains(args, "--no-index") {
			return out.String(), nil
		}
		return "", fmt.Errorf("%w：%s", err, strings.TrimSpace(stderr.String()))
	}
	return out.String(), nil
}

func gitRoot(cwd string) (string, error) {
	top, err := runGit(cwd, "rev-parse", "--show-toplevel")
	if err != nil {
		return cwd, err
	}
	return filepath.Clean(strings.TrimRight(top, "\r\n")), nil
}

type gitItem struct{ xy, path, orig string }

func gitStatus(dir string) ([]gitItem, error) {
	out, err := runGit(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	fields := strings.Split(out, "\x00")
	var result []gitItem
	for i := 0; i < len(fields); i++ {
		raw := fields[i]
		if len(raw) < 4 {
			continue
		}
		e := gitItem{xy: raw[:2], path: raw[3:]}
		if strings.ContainsAny(e.xy, "RC") && i+1 < len(fields) {
			i++
			e.orig = fields[i]
		}
		result = append(result, e)
	}
	return result, nil
}

func gitDiff(dir string, entry gitItem, hasHead bool) (string, error) {
	diff := func(args ...string) (string, error) {
		return runGit(dir, append([]string{"diff", "--no-ext-diff", "--no-textconv", "--color=never"}, args...)...)
	}
	if entry.xy == "??" {
		return diff("--no-index", "--", "/dev/null", filepath.Join(dir, entry.path))
	}
	if hasHead {
		return diff("HEAD", "--", entry.path)
	}
	cached, err := diff("--cached", "--", entry.path)
	if err != nil {
		return "", err
	}
	current, err := diff("--", entry.path)
	return cached + current, err
}

func (s *webServer) journalFile() string {
	id := s.sessionID
	if id == "" || !filepath.IsLocal(id) || filepath.Base(id) != id {
		return ""
	}
	return filepath.Join(s.app.Config.GocodeDir, "file-journal", id+".json")
}

func (s *webServer) loadJournal() {
	s.app.Journal = nil
	s.extra.journal = nil
	s.extra.journalError = ""
	path := s.journalFile()
	if path == "" {
		return
	}
	var records []kernel.Change
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return
	}
	if err != nil || json.Unmarshal(data, &records) != nil {
		s.extra.journalError = "读取文件快照失败"
		return
	}
	s.app.Journal = records
	s.extra.journal = slices.Clone(records)
}

func (s *webServer) saveJournal() {
	s.extra.journal = slices.Clone(s.app.Journal)
	s.extra.journalError = ""
	path := s.journalFile()
	if path == "" {
		return
	}
	data, err := json.Marshal(append([]kernel.Change{}, s.extra.journal...))
	if err != nil || os.MkdirAll(filepath.Dir(path), 0700) != nil || webWrite(path, data) != nil {
		s.extra.journalError = "保存文件快照失败"
	}
}

func realChange(path string) bool {
	real, err := core.CheckedPath(path)
	return os.IsNotExist(err) || err == nil && treeEqual(real, path)
}
func (s *webServer) changes() extraMap {
	result := extraMap{"files": []extraMap{}, "error": "无法读取 Git 变更，请确认当前项目是 Git 仓库且已安装 Git"}
	if s.extra.journalError != "" {
		result["journalError"] = s.extra.journalError
	}
	root, err := gitRoot(s.app.Config.Workspace)
	if err != nil {
		return result
	}
	entries, err := gitStatus(root)
	if err != nil {
		return result
	}
	_, headErr := runGit(root, "rev-parse", "--verify", "HEAD")
	records := s.extra.journal
	if !s.busy {
		records = s.app.Journal
	}
	paths := map[string]bool{}
	for _, entry := range records {
		paths[entry.Path] = true
	}
	files := []extraMap{}
	budget := gitLimit
	for _, e := range entries[:min(200, len(entries))] {
		full := filepath.Join(root, e.path)
		f := extraMap{"path": e.path, "staged": e.xy[0] != ' ' && e.xy[0] != '?', "untracked": e.xy == "??" || strings.Contains(e.xy, "A"), "deleted": strings.Contains(e.xy, "D"), "revertable": paths[full] && realChange(full), "diff": nil}
		if budget >= 0 {
			diff, err := gitDiff(root, e, headErr == nil)
			if err != nil {
				return result
			}
			budget -= len(diff)
			if budget >= 0 && strings.TrimSpace(diff) != "" {
				f["diff"] = diff
			}
		}
		files = append(files, f)
	}
	if len(entries) > 200 || budget < 0 {
		result["truncated"] = true
	}
	result["files"] = files
	delete(result, "error")
	return result
}

func (s *webServer) gitRoute(path string, body extraMap) (int, any) {
	// 空闲时以最新持久化记录判断可撤销性，防止别名重指后误用内存中的旧目标。
	if !s.busy && s.extra.journalError == "" && (path == "changes" || path == "changes/revert") {
		s.loadJournal()
	}
	if path == "changes" {
		return 200, s.changes()
	}
	if s.busy {
		return webError(409, "任务运行期间不能"+map[string]string{"changes/stage": "修改暂存区", "changes/revert": "撤销修改", "changes/commit": "提交"}[path])
	}
	root, err := gitRoot(s.app.Config.Workspace)
	if path != "changes/revert" && err != nil {
		return s.extraFailure(500, err)
	}
	switch path {
	case "changes/revert":
		name := webText(body, "path")
		if name == "" {
			return webError(400, "请提供要撤销的文件路径")
		}
		target := filepath.Join(root, name)
		if filepath.IsAbs(name) {
			target = filepath.Clean(name)
		}
		rel, err := filepath.Rel(s.app.Config.Workspace, target)
		const missing = "该文件没有本轮修改快照；只有 Agent 本轮通过编辑/写入工具改动的文件可撤销"
		if err != nil || !filepath.IsLocal(rel) || !realChange(target) {
			return webError(404, missing)
		}
		reverted, err := core.UndoFile(s.app, target)
		if err != nil {
			return webError(409, "文件在快照之后又被修改（可能是你手动编辑的），为保护你的改动未执行撤销；可用 Git 对比后自行处理")
		}
		if reverted == "" {
			return webError(404, missing)
		}
		s.saveJournal()
	case "changes/stage":
		raw, _ := body["paths"].([]any)
		const invalid = "paths 须为 1–50 个变更文件路径"
		if len(raw) < 1 || len(raw) > 50 {
			return webError(400, invalid)
		}
		staged, ok := body["staged"].(bool)
		if !ok {
			return webError(400, "staged 须为布尔值")
		}
		entries, err := gitStatus(root)
		if err != nil {
			return s.extraFailure(500, err)
		}
		known := map[string]bool{}
		for _, e := range entries {
			known[e.path] = true
			known[e.orig] = true
		}
		args := []string{"add", "-A", "--"}
		if !staged {
			args = []string{"reset", "--quiet", "HEAD", "--"}
			if _, err := runGit(root, "rev-parse", "--verify", "HEAD"); err != nil {
				args = []string{"rm", "--cached", "--quiet", "--"}
			}
		}
		for _, v := range raw {
			item, ok := v.(string)
			if !ok || item == "" {
				return webError(400, invalid)
			}
			if !known[item] {
				return webError(400, item+" 不在当前变更列表中")
			}
			args = append(args, item)
		}
		if _, err := runGit(root, args...); err != nil {
			return s.extraFailure(500, err)
		}
	case "changes/commit":
		msg := trimmed(body, "message")
		if msg == "" || stringLength(msg) > 2000 {
			return webError(400, "提交说明须为 1–2000 个字符")
		}
		staged, err := runGit(root, "diff", "--cached", "--name-only")
		if err != nil {
			return s.extraFailure(500, err)
		}
		if strings.TrimSpace(staged) == "" {
			return webError(409, "没有已暂存的变更；先勾选要提交的文件")
		}
		if _, err := runGit(root, "commit", "-m", msg); err != nil {
			return s.extraFailure(500, fmt.Errorf("提交失败：%w", err))
		}
	}
	return 200, extraMap{"ok": true, "changes": s.changes()}
}

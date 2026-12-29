package shell

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"gcode/internal/core"
)

func (t automationTask) branch() string { return "tcode-" + t.ID[:8] }

type treeState struct {
	path, upstream     string
	registered, exists bool
}

func treeEqual(a, b string) bool {
	return a == b || runtime.GOOS == "windows" && strings.EqualFold(a, b)
}

// 只处理数据目录下固定位置、注册记录和任务分支三者一致的工作树。
func inspectTree(dir string, t automationTask) (treeState, error) {
	var state treeState
	if !taskID.MatchString(t.ID) {
		return state, errors.New("任务标识损坏，拒绝清理")
	}
	root, err := core.CheckedPath(dir)
	if err != nil {
		return state, err
	}
	taskDir := filepath.Join(root, t.ID)
	state.path = filepath.Join(taskDir, "worktree")
	if t.Path != "" && !treeEqual(filepath.Clean(t.Path), state.path) {
		return state, errors.New("worktree 路径归属不符，拒绝清理")
	}
	for _, p := range []string{taskDir, state.path} {
		if info, err := os.Lstat(p); err == nil && (!info.IsDir() || info.Mode()&os.ModeIrregular != 0) {
			return state, errors.New("任务目录归属不符，拒绝清理")
		}
	}
	listing, err := runGit(t.Workspace, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return state, err
	}
	ref := "refs/heads/" + t.branch()
	for _, entry := range strings.Split(listing, "\x00\x00") {
		var location, branch string
		for _, line := range strings.Split(entry, "\x00") {
			if x, ok := strings.CutPrefix(line, "worktree "); ok {
				location = filepath.Clean(x)
			}
			if x, ok := strings.CutPrefix(line, "branch "); ok {
				branch = x
			}
		}
		ours := treeEqual(location, state.path)
		if ours != (branch == ref) {
			return state, errors.New("worktree 分支归属不符，拒绝清理")
		}
		if ours {
			state.registered = true
		}
	}
	if _, err := os.Lstat(state.path); !os.IsNotExist(err) && !state.registered {
		return state, errors.New("目录不在 Git worktree 注册中，拒绝清理")
	}
	refs, err := runGit(t.Workspace, "for-each-ref", "--format=%(refname) %(upstream)", ref)
	if err != nil {
		return state, err
	}
	for _, line := range strings.Split(refs, "\n") {
		if name, upstream, _ := strings.Cut(line, " "); name == ref {
			state.exists = true
			state.upstream = strings.TrimSpace(upstream)
		}
	}
	return state, nil
}

func prepareWorktree(dir string, t automationTask) (string, error) {
	state, err := inspectTree(dir, t)
	if err != nil {
		return "", err
	}
	if state.registered && webDirectory(state.path) == "" {
		return "", errors.New("worktree 目录缺失，请先清理剩余资源")
	}
	if !state.registered && state.exists {
		return "", errors.New("任务分支仍存在，请先清理剩余资源")
	}
	current, ok := loadAutomation(dir, t.ID)
	if !ok {
		return "", errors.New("任务记录损坏")
	}
	current.Path = state.path
	if err := saveAutomation(dir, current); err != nil {
		return "", err
	}
	if !state.registered {
		if _, err := runGit(t.Workspace, "worktree", "add", "--no-track", state.path, "-b", t.branch()); err != nil {
			after, checkErr := inspectTree(dir, current)
			current.Pending = checkErr != nil || after.exists || after.registered
			if !after.registered {
				current.Path = ""
			}
			_ = saveAutomation(dir, current)
			return "", err
		}
	}
	return state.path, nil
}

func commitWorktree(path string) error {
	check := func() (string, error) {
		return runGit(path, "status", "--porcelain", "--untracked-files=all", "--ignored=matching")
	}
	status, err := check()
	if err != nil || status == "" {
		return err
	}
	for _, line := range strings.Split(status, "\n") {
		if strings.HasPrefix(line, "!! ") {
			return errors.New("worktree 含 Git 忽略的文件；请先处理这些文件或显式丢弃，不能自动提交或删除")
		}
	}
	if _, err := runGit(path, "add", "-A"); err != nil {
		return err
	}
	if _, err := runGit(path, "commit", "-m", "tcode: 固化任务产出"); err != nil {
		return err
	}
	status, err = check()
	if err != nil {
		return err
	}
	if status != "" {
		return errors.New("提交后 worktree 仍有文件变化，请检查后重试")
	}
	return nil
}

func (s *webServer) cleanWorktree(dir string, t automationTask, mode string) (int, any) {
	const missing = "该任务没有可清理的 worktree"
	if !t.Worktree && t.Path == "" && !t.Pending {
		return webError(404, missing)
	}
	st, err := inspectTree(dir, t)
	if err != nil {
		return s.extraFailure(500, err)
	}
	if !st.registered && !st.exists && t.Path == "" && !t.Pending {
		return webError(404, missing)
	}
	if mode == "merged" && st.registered {
		if !st.exists {
			return webError(500, "任务分支引用缺失，已保留 worktree；请修复引用或显式丢弃")
		}
		if err := commitWorktree(st.path); err != nil {
			return s.extraFailure(500, fmt.Errorf("任务产出固化失败，未清理 worktree：%w", err))
		}
	}
	if mode == "merged" && st.exists {
		for _, ref := range []string{"HEAD", st.upstream} {
			if ref == "" {
				continue
			}
			if _, err := runGit(t.Workspace, "merge-base", "--is-ancestor", t.branch(), ref); err != nil {
				var exit *exec.ExitError
				if errors.As(err, &exit) && exit.ExitCode() == 1 {
					return webError(409, "分支尚未包含在主工作区当前 HEAD 或配置的上游（upstream）中；请先合并，并检查上游设置后重试，或显式丢弃")
				}
				return s.extraFailure(500, err)
			}
		}
	}
	t.Pending = true
	if t.Interval > 0 {
		paused := true
		t.Paused = &paused
	}
	if err := saveAutomation(dir, t); err != nil {
		return s.extraFailure(500, err)
	}
	if st.registered {
		_, err := runGit(t.Workspace, "-c", "status.showUntrackedFiles=all", "worktree", "remove", st.path)
		if err != nil && mode == "discard" {
			_, err = runGit(t.Workspace, "worktree", "remove", "--force", st.path)
		}
		if err != nil {
			return s.extraFailure(500, fmt.Errorf("worktree 移除失败，请检查目录后重试：%w", err))
		}
	}
	t.Path = ""
	if err := saveAutomation(dir, t); err != nil {
		return s.extraFailure(500, err)
	}
	if st.exists {
		flag := "-d"
		if mode == "discard" {
			flag = "-D"
		}
		if _, err := runGit(t.Workspace, "branch", flag, t.branch()); err != nil {
			return s.extraFailure(500, err)
		}
	}
	t.Pending = false
	if err := saveAutomation(dir, t); err != nil {
		return s.extraFailure(500, err)
	}
	return s.changed()
}

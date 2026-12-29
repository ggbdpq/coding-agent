package tools

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func makeDirAlias(t *testing.T, target, alias string) {
	t.Helper()
	if runtime.GOOS != "windows" {
		if err := os.Symlink(target, alias); err != nil {
			t.Fatal(err)
		}
		return
	}
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"), "/d", "/c", "mklink", "/J", alias, target)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("创建目录联接失败 %v %s", err, output)
	}
}

func TestOutsideAliasPointsToWorkspace(t *testing.T) {
	work := t.TempDir()
	alias := filepath.Join(t.TempDir(), "workspace-alias")
	makeDirAlias(t, work, alias)
	if err := os.WriteFile(filepath.Join(work, "tracked.txt"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"tracked.txt", "fresh.txt"} {
		target, err := realPath(filepath.Join(alias, file))
		if err != nil || target != filepath.Join(work, file) || !within(work, target) {
			t.Errorf("别名 %s 未解析为工作区目标 %q %v", file, target, err)
		}
	}
}

// 工作目录 / 白名单目录里的符号链接指向外部时，越界判定必须按链接的真实目标算。
//
//nolint:paralleltest // t.Chdir 改进程工作目录，不能并行。
func TestPathGuardFollowsSymlinks(t *testing.T) {
	work := t.TempDir()
	outside := t.TempDir()

	for name, dst := range map[string]string{
		"link":     outside,
		"inside":   filepath.Join(work, "..foo"),
		"dangling": filepath.Join(outside, "not-yet.txt"),
	} {
		makeDirAlias(t, dst, filepath.Join(work, name))
	}

	if err := os.Mkdir(filepath.Join(work, "..foo"), 0o750); err != nil {
		t.Fatal(err)
	}

	t.Chdir(work)

	cases := []struct {
		path        string
		wantOutside bool
	}{
		{"plain.txt", false},
		{"sub/new.txt", false},
		{"..foo/a.txt", false},
		{"../x.txt", true},
		{"link/x.txt", true},
		{"inside/x.txt", false},
		{"dangling", true},
	}
	app := allowWriteApp(work)

	for _, tc := range cases {
		if got := ResolvePath(tc.path).Outside; got != tc.wantOutside {
			t.Errorf("ResolvePath(%q).Outside = %v, want %v", tc.path, got, tc.wantOutside)
		}

		if got := InAllowWriteDirs(app, tc.path); got == tc.wantOutside {
			t.Errorf("InAllowWriteDirs(%q) = %v, want %v", tc.path, got, !tc.wantOutside)
		}
	}
}

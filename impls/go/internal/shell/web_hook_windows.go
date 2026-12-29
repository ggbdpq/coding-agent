package shell

import (
	"context"
	"gcode/internal/core"
	"os"
	"os/exec"
	"path/filepath"
)

func hookCommand(ctx context.Context, command string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	core.PrepareCommand(cmd)
	// cmd /S /C 自行剥离外围引号，不能再按 C 运行时规则转义中间的路径和脚本引号。
	cmd.SysProcAttr.CmdLine = "cmd.exe /D /S /C \"" + command + "\""
	return cmd
}

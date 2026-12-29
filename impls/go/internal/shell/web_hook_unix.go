//go:build !windows

package shell

import (
	"context"
	"gcode/internal/core"
	"os/exec"
)

func hookCommand(ctx context.Context, command string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "/bin/sh", "-c", command)
	core.PrepareCommand(cmd)
	return cmd
}

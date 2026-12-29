package commands

import (
	"gcode/internal/kernel"
	"strings"
	"testing"
)

func TestMemoryForget(t *testing.T) {
	app := &kernel.App{Config: &kernel.Config{GocodeDir: t.TempDir()}}
	MemoryCmd().Run(app, []string{"记忆"})
	MemoryCmd().Run(app, []string{"第二条"})
	MemoryCmd().Run(app, []string{"forget", "m1"})
	got := Memory(app, nil)
	if strings.Contains(got, "[m1]") || !strings.Contains(got, "[m2] 第二条 [manual|") {
		t.Fatal(got)
	}
}

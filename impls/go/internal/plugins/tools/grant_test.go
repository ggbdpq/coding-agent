package tools

import "testing"

func TestGrantExcludesCompoundAndInterpreter(t *testing.T) {
	for _, cmd := range []string{"env cp x y", "bash -c echo", "cmd.exe /c foo", "pwsh -Command x", "cp x y && echo", "cp x y; echo", "cp x y | echo", "cp x y\nwhoami", "cp x ${var}", "cp x $(pwd)", "cp x y >z", "cp x y&"} {
		if key := bashGrantKey(map[string]any{"command": cmd}); key != "" {
			t.Errorf("复合命令不得授予 %s", key)
		}
	}
	if key := bashGrantKey(map[string]any{"command": "cp x y"}); key != "bash:cp" {
		t.Error(key)
	}
}

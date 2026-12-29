package commands

import (
	"fmt"
	"gcode/internal/kernel"
	"gcode/internal/plugins/tools"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func MemoryCmd() *kernel.CommandDef {
	return &kernel.CommandDef{Name: "memory", Usage: "/memory [内容 | forget <m序号> | clear]", Summary: "查看、追加或删除长期记忆", Run: func(app *kernel.App, args []string) kernel.CommandOutcome {
		app.Println(Memory(app, args))
		return kernel.CommandOutcome{}
	}}
}

func Memory(app *kernel.App, args []string) string {
	file := filepath.Join(app.Config.GocodeDir, "memory.md")
	data, err := os.ReadFile(file)
	if err != nil && !os.IsNotExist(err) {
		return "错误：读取记忆失败"
	}
	if len(args) == 0 {
		if len(data) == 0 {
			return "长期记忆为空。用 /memory <内容> 追加一条，/memory forget <m序号> 删除单条，/memory clear 清空。"
		}
		return strings.TrimSpace(string(data))
	}
	switch args[0] {
	case "clear":
		if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
			return "错误：清空记忆失败"
		}
		return "已清空长期记忆。"
	case "forget":
		n := 0
		if len(args) > 1 {
			n, _ = strconv.Atoi(strings.TrimPrefix(strings.ToLower(args[1]), "m"))
		}
		if n <= 0 {
			return "用法：/memory forget <m序号>"
		}
		id := fmt.Sprintf("m%d", n)
		lines := strings.Split(string(data), "\n")
		for i, line := range lines {
			if strings.HasPrefix(line, "- ["+id+"] ") {
				if os.WriteFile(file, []byte(strings.Join(append(lines[:i], lines[i+1:]...), "\n")), 0600) != nil {
					return "错误：删除记忆失败"
				}
				return "已删除 " + id + "：" + kernel.Ellipsis(strings.TrimPrefix(line, "- "), 200)
			}
		}
		return "未找到条目 " + id
	default:
		session := "-"
		if store, ok := app.Store.(interface{ CurrentID() string }); ok {
			session = store.CurrentID()
		}
		text := strings.Join(args, " ")
		if tools.AppendMemory(app.Config.GocodeDir, text, "manual", session) != nil {
			return "错误：追加记忆失败"
		}
		return "已追加到长期记忆（本轮对话已注入，新追加内容下轮生效）：" + text
	}
}

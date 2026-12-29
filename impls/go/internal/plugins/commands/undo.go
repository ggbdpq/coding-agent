package commands

import (
	"gcode/internal/core"
	"gcode/internal/kernel"
)

func UndoCmd() *kernel.CommandDef {
	return &kernel.CommandDef{Name: "undo", Usage: "/undo", Summary: "撤销上一次文件写入、编辑或批量补丁", Run: func(app *kernel.App, _ []string) kernel.CommandOutcome {
		if app.PlanMode != nil && app.PlanMode.Value {
			app.Println("只读规划模式中无法撤销文件修改")
			return kernel.CommandOutcome{}
		}
		path, err := core.UndoLast(app)
		switch {
		case err != nil:
			app.Println("撤销失败：", err)
		case path == "":
			app.Println("暂无可撤销的文件修改。")
		default:
			app.Println("已撤销上一次文件修改。")
		}
		return kernel.CommandOutcome{}
	}}
}

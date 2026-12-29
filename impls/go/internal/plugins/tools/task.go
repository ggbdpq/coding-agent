package tools

import (
	"gcode/internal/core"
	"gcode/internal/kernel"
)

func NewTask() *kernel.ToolDef {
	return &kernel.ToolDef{Name: "task", Description: "派生一个深度 1 的独立子任务，工具权限只能缩小。返回总结和结构化结果。",
		Parameters: map[string]any{"type": "object", "required": []string{"description", "prompt"}, "properties": map[string]any{
			"description": map[string]any{"type": "string"},
			"prompt":      map[string]any{"type": "string", "description": "包含全部必要背景和独立任务指令"},
			"tools":       map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"budget": map[string]any{"type": "object", "properties": map[string]any{
				"maxRounds": map[string]any{"type": "integer", "minimum": 0},
				"maxTokens": map[string]any{"type": "integer", "minimum": 0},
				"timeoutMs": map[string]any{"type": "integer", "minimum": 0},
			}},
		}}, Run: core.RunSubagent}
}

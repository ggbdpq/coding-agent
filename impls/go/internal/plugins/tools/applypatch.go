// apply_patch 工具：多文件预验后批量编辑——先对全部编辑做预验（每条 old_string 必须在其
// 文件中存在；多处出现需显式 replace_all），任一失败则整体不应用并逐条报告；
// 全部通过后才写入。
// 预验失败保证零写入；通过后逐文件写入，写入阶段失败不保证回滚。
// 安全边界：逐次确认，preview 列出全部目标文件。
package tools

import (
	"context"
	"fmt"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"os"
	"strings"
	"unicode/utf8"
)

// preparedEdit 预验通过、待写入的一条编辑。
type preparedEdit struct {
	abs     string
	display string
	next    string
}

// NewApplyPatch 构造 apply_patch 工具插件。
func NewApplyPatch() *kernel.ToolDef {
	return &kernel.ToolDef{
		Name: "apply_patch",
		Description: "对多个文件一次应用多处精确替换（每个规范路径只允许一条编辑；预验失败零写入；写入失败不保证回滚）。" +
			"适合跨文件的重命名/批量调整；单文件小改动仍优先用 edit。",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"edits": map[string]any{
					"type":        "array",
					"description": "编辑列表，每项 {file_path, old_string, new_string, replace_all?}",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"file_path":   map[string]any{"type": "string"},
							"old_string":  map[string]any{"type": "string"},
							"new_string":  map[string]any{"type": "string"},
							"replace_all": map[string]any{"type": "boolean"},
						},
						"required": []string{"file_path", "old_string", "new_string"},
					},
				},
			},
			"required": []string{"edits"},
		},
		NeedsPermission: true,
		Preview: func(args map[string]any) string {
			edits, _ := args["edits"].([]any)

			var files []string

			seen := map[string]bool{}

			for _, e := range edits {
				m, _ := e.(map[string]any)

				f, _ := m["file_path"].(string)
				if !seen[f] {
					seen[f] = true
					files = append(files, f)
				}
			}

			lines := make([]string, 0, len(files))
			for _, f := range files {
				lines = append(lines, "  · "+f)
			}

			return fmt.Sprintf("批量补丁：%d 处编辑，涉及 %d 个文件\n%s",
				len(edits), len(files), strings.Join(lines, "\n"))
		},
		Run: runApplyPatch,
	}
}

// runApplyPatch 工具壳：两阶段——全量预验（不改磁盘）→ 全部通过才逐条写入。
func runApplyPatch(ctx context.Context, args map[string]any) string {
	raw, _ := args["edits"].([]any)
	if len(raw) == 0 {
		return "错误：edits 不能为空"
	}

	// 第一阶段：全量预验（读文件 + 唯一性检查），不改任何磁盘内容
	cache := map[string]string{}
	prepared := make([]preparedEdit, 0, len(raw))

	var errs []string

	for i, e := range raw {
		m, _ := e.(map[string]any)
		file, _ := m["file_path"].(string)
		oldString, _ := m["old_string"].(string)
		newString, valid := m["new_string"].(string)
		if !valid {
			errs = append(errs, fmt.Sprintf("#%d：new_string 必须是字符串", i))
			continue
		}
		replaceAll, _ := m["replace_all"].(bool)

		if file == "" || oldString == "" {
			errs = append(errs, fmt.Sprintf("#%d：缺少 file_path 或 old_string", i))
			continue
		}

		abs, ok := toolPath(ctx, file, false)
		if !ok {
			errs = append(errs, fmt.Sprintf("#%d：文件路径超出工作区", i))
			continue
		}
		if _, duplicate := cache[abs]; duplicate {
			errs = append(errs, fmt.Sprintf("#%d：同一文件不能包含多条编辑：%s", i, file))
			continue
		}

		original, ok := cache[abs]
		if !ok {
			data, err := os.ReadFile(abs)
			if err != nil || !utf8.Valid(data) {
				errs = append(errs, fmt.Sprintf("#%d：无法读取 %s", i, file))
				continue
			}

			original = string(data)
			cache[abs] = original
		}

		count := strings.Count(original, oldString)
		if count == 0 {
			errs = append(errs, fmt.Sprintf("#%d：%s 中未找到 old_string", i, file))
		} else if count > 1 && !replaceAll {
			errs = append(errs, fmt.Sprintf("#%d：%s 中 old_string 出现 %d 次（需 replace_all 或更多上下文）", i, file, count))
			continue
		}

		next := strings.Replace(original, oldString, newString, 1)
		if replaceAll && count > 1 {
			next = strings.ReplaceAll(original, oldString, newString)
		}

		prepared = append(prepared, preparedEdit{abs: abs, display: file, next: next})
	}

	if len(errs) > 0 {
		lines := make([]string, 0, len(errs))
		for _, s := range errs {
			lines = append(lines, "- "+s)
		}

		return "错误：预验未通过，未写入任何文件。\n" + strings.Join(lines, "\n")
	}

	changes := make([]kernel.Change, 0, len(prepared))
	for _, p := range prepared {
		changes = append(changes, kernel.Change{Path: p.abs, Before: []byte(cache[p.abs]), After: []byte(p.next), Existed: true})
	}
	if err := core.ApplyChanges(ctx, changes); err != nil {
		return fmt.Sprintf("错误：写入失败：%s", err)
	}

	displays := map[string]bool{}
	uniq := 0

	for _, p := range prepared {
		if !displays[p.display] {
			displays[p.display] = true
			uniq++
		}
	}

	return fmt.Sprintf("已应用补丁：%d 处编辑，涉及 %d 个文件", len(prepared), uniq)
}

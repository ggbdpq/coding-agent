package tools

import (
	"context"
	"fmt"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

var memoryLock sync.Mutex
var memoryID = regexp.MustCompile(`\[m([0-9]+)\]`)

func AppendMemory(dir, text, source, session string) error {
	memoryLock.Lock()
	defer memoryLock.Unlock()
	file := filepath.Join(dir, "memory.md")
	data, err := os.ReadFile(file)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	maxID := 0
	for _, match := range memoryID.FindAllSubmatch(data, -1) {
		n, _ := strconv.Atoi(string(match[1]))
		maxID = max(maxID, n)
	}
	fileOut, err := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return err
	}
	prefix := ""
	if len(data) == 0 {
		prefix = "# 长期记忆\n"
	} else if data[len(data)-1] != '\n' {
		prefix = "\n"
	}
	_, err = fmt.Fprintf(fileOut, "%s- [m%d] %s [%s|%s|%s]\n", prefix, maxID+1, strings.Join(strings.Fields(text), " "), source, time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), session)
	closeErr := fileOut.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func NewMemoryAppend() *kernel.ToolDef {
	return &kernel.ToolDef{Name: "memory_append", Description: "追加一条跨会话长期记忆，不能修改或删除既有内容。", NeedsPermission: true,
		Parameters: map[string]any{"type": "object", "properties": map[string]any{"content": map[string]any{"type": "string", "maxLength": 500}}, "required": []string{"content"}},
		Preview: func(args map[string]any) string {
			text, _ := args["content"].(string)
			return "追加到长期记忆：" + kernel.Ellipsis(text, 300)
		},
		Run: func(ctx context.Context, args map[string]any) string {
			text, _ := args["content"].(string)
			text = strings.TrimSpace(text)
			if text == "" {
				return "错误：content 不能为空"
			}
			if len(utf16.Encode([]rune(text))) > 500 {
				return "错误：单条记忆不超过 500 字符"
			}
			app := core.AppFromContext(ctx)
			if app == nil || ctx.Err() != nil {
				return "错误：没有活动会话"
			}
			if err := AppendMemory(app.Config.GocodeDir, text, "tool", "-"); err != nil {
				return "错误：无法追加记忆"
			}
			return "已记录到长期记忆（下轮对话注入）：" + text
		}}
}

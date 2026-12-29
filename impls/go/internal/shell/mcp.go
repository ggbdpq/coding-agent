package shell

import (
	"context"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

func mcpServers(config extraMap) []extraMap { return extraList(config["mcpServers"]) }

var mcpName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,40}$`)

func validateMCP(body, previous extraMap, catalog bool) (extraMap, string) {
	name, command, endpoint := trimmed(body, "name"), trimmed(body, "command"), strings.TrimRight(trimmed(body, "url"), "/")
	if !mcpName.MatchString(name) {
		return nil, "名称须为 1–40 个字母、数字、下划线或连字符"
	}
	if v, exists := body["url"]; exists {
		if _, ok := v.(string); !ok || (catalog || endpoint != "") && !httpEndpoint(endpoint) {
			return nil, "MCP 端点须为 HTTP(S) 地址"
		}
	}
	if command == "" && endpoint == "" {
		return nil, "启动命令或 MCP 端点至少填写一项"
	}
	server := extraMap{"name": name, "command": command}
	if endpoint != "" {
		server["url"] = endpoint
	}
	if v, ok := body["args"]; ok {
		args, ok := v.([]any)
		if !ok || len(webStrings(v)) != len(args) {
			return nil, "启动参数须为字符串数组"
		}
		server["args"] = args
	}
	if env, ok := previous["env"]; ok {
		server["env"] = env
	}
	if v, exists := body["env"]; exists {
		const invalid = "环境变量须为字符串到字符串的映射"
		env, ok := v.(extraMap)
		if !ok {
			return nil, invalid
		}
		for _, val := range env {
			if _, ok := val.(string); !ok {
				return nil, invalid
			}
		}
		server["env"] = env
	}
	if catalog {
		server["description"] = webText(body, "description")
		if server["description"] == "" {
			server["description"] = "（无描述）"
		}
		return server, ""
	}
	id := webText(body, "id")
	if id == "" {
		id = extraID()
	}
	server["id"] = id
	server["enabled"] = body["enabled"] == true
	if body["trusted"] == true {
		server["trusted"] = true
	}
	if v, ok := body["trustedTools"]; ok {
		const invalid = "免审批工具须为非空工具名列表"
		list, ok := v.([]any)
		if !ok {
			return nil, invalid
		}
		trusted := []any{}
		for _, raw := range list {
			tool, _ := raw.(string)
			tool = strings.TrimSpace(tool)
			if tool == "" {
				return nil, invalid
			}
			if !slices.Contains(trusted, any(tool)) {
				trusted = append(trusted, tool)
			}
		}
		server["trustedTools"] = trusted
	}
	return server, ""
}
func mcpCatalog(dir string) extraMap {
	builtins := []extraMap{
		{"name": "filesystem", "description": "文件系统访问（官方参考实现）：把指定目录暴露为可读写资源与工具", "command": "npx", "args": []string{"-y", "@modelcontextprotocol/server-filesystem", "<目录路径>"}},
		{"name": "memory", "description": "基于本地知识图谱的持久记忆（官方参考实现）", "command": "npx", "args": []string{"-y", "@modelcontextprotocol/server-memory"}},
		{"name": "everything", "description": "MCP 全能力测试服务器（官方参考实现），适合验证桥接是否工作", "command": "npx", "args": []string{"-y", "@modelcontextprotocol/server-everything"}},
		{"name": "fetch", "description": "网页抓取（官方参考实现）：把网页内容转换为 Markdown", "command": "uvx", "args": []string{"mcp-server-fetch"}},
	}
	result := extraMap{"catalog": builtins, "userCount": 0}
	data, err := os.ReadFile(filepath.Join(dir, "mcp-catalog.json"))
	if os.IsNotExist(err) {
		return result
	}
	result["catalogError"] = "mcp-catalog.json 格式无效（解析失败），已回退内置目录"
	var entries []extraMap
	if err != nil || json.Unmarshal(data, &entries) != nil || entries == nil {
		return result
	}
	all := slices.Clone(builtins)
	for _, entry := range entries {
		server, msg := validateMCP(entry, nil, true)
		if msg != "" {
			return result
		}
		delete(server, "env")
		idx := slices.IndexFunc(all, func(item extraMap) bool { return item["name"] == server["name"] })
		if idx < 0 {
			all = append(all, server)
		} else {
			all[idx] = server
		}
	}
	return extraMap{"catalog": all, "userCount": len(entries)}
}

func (s *webServer) mcpRoute(path string, body extraMap) (int, any) {
	if path == "mcp/catalog" {
		return 200, mcpCatalog(s.app.Config.GocodeDir)
	}
	if path == "mcp/test" && (s.busy || s.automationRunning()) {
		return webError(409, "主会话、连接测试或自动化任务正在运行，请等待完成或先停止")
	}
	if s.busy {
		if path == "mcp/servers/delete" {
			return webError(409, "任务运行期间不能删除 MCP 服务器")
		}
		return webError(409, "任务运行期间不能修改 MCP 服务器")
	}
	servers, id := mcpServers(s.config), webText(body, "id")
	idx := extraIndex(servers, id)
	var previous extraMap
	if idx >= 0 {
		previous = servers[idx]
	} else if path == "mcp/test" || path == "mcp/servers/enabled" {
		return webError(404, "没有这个 MCP 服务器")
	}
	switch path {
	case "mcp/test":
		ctx, cancel := context.WithCancel(s.ctx)
		defer cancel()
		status, cwd := s.status, s.app.Config.Workspace
		s.busy, s.status, s.abort = true, "running", cancel
		s.sendState()
		s.mu.Unlock()
		result, err := s.extra.mcp.Test(ctx, previous, cwd)
		s.mu.Lock()
		s.busy, s.status, s.abort = false, status, nil
		s.sendState()
		if err != nil {
			return s.extraFailure(502, err)
		}
		return 200, result
	case "mcp/servers/delete":
		if idx >= 0 {
			servers = slices.Delete(servers, idx, idx+1)
		}
	case "mcp/servers/enabled":
		enabled, ok := body["enabled"].(bool)
		if !ok {
			return webError(400, "enabled 须为布尔值")
		}
		servers[idx] = maps.Clone(previous)
		servers[idx]["enabled"] = enabled
	default:
		server, msg := validateMCP(body, previous, false)
		if msg != "" {
			return webError(400, msg)
		}
		if idx < 0 {
			servers = append(servers, server)
		} else {
			servers[idx] = server
		}
	}
	if err := s.save(extraMap{"mcpServers": extraArray(servers)}); err != nil {
		return s.extraFailure(500, err)
	}
	if id != "" {
		s.extra.mcp.Shutdown(id)
	}
	return s.changed()
}

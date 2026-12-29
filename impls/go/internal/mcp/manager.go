package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"gcode/internal/kernel"
)

// Manager 只公布握手完成的连接。关停或配置变更使仍在握手的连接失效。
type Manager struct {
	mu         sync.Mutex
	connected  map[string]*connection
	generation map[string]int
}

func (m *Manager) Shutdown(id string) {
	m.mu.Lock()
	if m.generation == nil {
		m.generation = map[string]int{}
	}
	m.generation[id]++
	c := m.connected[id]
	delete(m.connected, id)
	m.mu.Unlock()
	if c != nil {
		c.close()
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	conns := m.connected
	for id := range m.generation {
		m.generation[id]++
	}
	m.connected = nil
	m.mu.Unlock()
	for _, c := range conns {
		c.close()
	}
}
func (m *Manager) lookup(id string) *connection {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.connected[id]
}

func (m *Manager) ConnectEnabled(ctx context.Context, servers []object, cwd string) {
	var wg sync.WaitGroup
	for _, server := range servers {
		if server["enabled"] == true {
			wg.Go(func() { _, _ = m.Test(ctx, server, cwd) })
		}
	}
	wg.Wait()
}

func (m *Manager) Test(ctx context.Context, server object, cwd string) (object, error) {
	id := field(server, "id")
	m.mu.Lock()
	c := m.connected[id]
	if m.generation == nil {
		m.generation = map[string]int{}
	}
	generation := m.generation[id]
	m.generation[id] = generation
	if c != nil && (c.broken.Load() || c.cmd != nil && c.cwd != cwd) {
		delete(m.connected, id)
		m.mu.Unlock()
		c.close()
		c = nil
	} else {
		m.mu.Unlock()
	}
	if c == nil {
		var err error
		c, err = connect(ctx, server, cwd)
		if err != nil {
			return nil, err
		}
		m.mu.Lock()
		stale := m.generation[id] != generation
		previous := m.connected[id]
		if !stale && previous == nil {
			if m.connected == nil {
				m.connected = map[string]*connection{}
			}
			m.connected[id] = c
		}
		m.mu.Unlock()
		if stale || previous != nil {
			c.close()
			if stale {
				return nil, context.Canceled
			}
			c = previous
		}
	}
	names := make([]string, 0, len(c.tools))
	for _, t := range c.tools {
		names = append(names, field(t, "name"))
	}
	return object{"tools": names, "resources": len(c.resources), "prompts": len(c.prompts)}, nil
}

func connect(parent context.Context, server object, cwd string) (*connection, error) {
	if err := parent.Err(); err != nil {
		return nil, err
	}
	const timeout = 10 * time.Second
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	version := "2025-03-26"
	c := &connection{url: field(server, "url")}
	if c.url == "" {
		var err error
		version = "2024-11-05"
		c, err = command(server, cwd)
		if err != nil {
			return nil, err
		}
	}
	params := object{"protocolVersion": version, "capabilities": object{}, "clientInfo": object{"name": "gcode", "version": kernel.Version}}
	if _, err := c.request(ctx, "initialize", params, timeout); err != nil {
		c.close()
		return nil, err
	}
	if _, err := c.request(ctx, "notifications/initialized", object{}, timeout); err != nil {
		c.close()
		return nil, err
	}
	tools, err := c.request(ctx, "tools/list", object{}, timeout)
	if err != nil {
		c.close()
		return nil, err
	}
	c.tools = records(tools["tools"])
	resources, _ := c.request(parent, "resources/list", object{}, timeout)
	prompts, _ := c.request(parent, "prompts/list", object{}, timeout)
	if err := parent.Err(); err != nil {
		c.close()
		return nil, err
	}
	c.resources = records(resources["resources"])
	c.prompts = records(prompts["prompts"])
	return c, nil
}

func (m *Manager) Prompt(servers []object) string {
	blocks := []string{}
	for _, server := range servers {
		c := m.lookup(field(server, "id"))
		if server["enabled"] != true || c == nil || len(c.resources)+len(c.prompts) == 0 {
			continue
		}
		name := field(server, "name")
		lines := []string{"MCP 服务器 " + name + "："}
		for _, r := range c.resources {
			lines = append(lines, "- 资源 "+field(r, "uri")+" — "+field(r, "name"))
		}
		for _, p := range c.prompts {
			lines = append(lines, "- 提示词 "+field(p, "name")+" — "+field(p, "description")+"（用 "+name+" 的 get_prompt 工具获取）")
		}
		blocks = append(blocks, strings.Join(lines, "\n"))
	}
	if len(blocks) == 0 {
		return ""
	}
	return "\n\n# 可用的 MCP 资源与提示词\n" + strings.Join(blocks, "\n\n")
}

func (m *Manager) Tools(servers []object) []*kernel.ToolDef {
	var tools []*kernel.ToolDef
	for _, s := range servers {
		c := m.lookup(field(s, "id"))
		if c == nil || s["enabled"] != true {
			continue
		}
		for _, t := range c.tools {
			name := field(t, "name")
			desc := field(t, "description")
			if desc == "" {
				desc = "MCP 工具 " + name
			}
			schema, _ := t["inputSchema"].(object)
			if schema["type"] != "object" {
				schema = object{"type": "object", "properties": object{}}
			}
			tools = append(tools, c.tool(s, name, desc+"（来自 MCP 服务器 "+field(s, "name")+"）", schema, "tools/call"))
		}
		if len(c.resources) > 0 {
			var list []string
			for _, r := range c.resources {
				list = append(list, field(r, "uri")+" — "+field(r, "name"))
			}
			schema := object{"type": "object", "required": []string{"uri"}, "properties": object{"uri": object{"type": "string", "description": "要读取的资源 URI"}}}
			tools = append(tools, c.tool(s, "read_resource", "读取 MCP 服务器 "+field(s, "name")+" 的资源正文。可用资源：\n"+strings.Join(list, "\n"), schema, "resources/read"))
		}
		if len(c.prompts) > 0 {
			var list []string
			for _, p := range c.prompts {
				list = append(list, field(p, "name")+" — "+field(p, "description"))
			}
			schema := object{"type": "object", "required": []string{"name"}, "properties": object{"name": object{"type": "string", "description": "提示词名称"}, "arguments": object{"type": "object", "description": "模板参数"}}}
			tools = append(tools, c.tool(s, "get_prompt", "获取 MCP 服务器 "+field(s, "name")+" 的提示词模板生成文本。可用提示词：\n"+strings.Join(list, "\n"), schema, "prompts/get"))
		}
	}
	return tools
}

func (c *connection) tool(s object, name, desc string, schema object, method string) *kernel.ToolDef {
	server := field(s, "name")
	t := &kernel.ToolDef{Name: "mcp__" + server + "__" + name, Description: desc, Parameters: schema, NeedsPermission: true}
	if s["trusted"] == true || (method == "tools/call" && slices.Contains(stringList(s["trustedTools"]), name)) {
		t.SkipPermission = func(object, *kernel.App) bool { return true }
	}
	t.Preview = func(args object) string {
		switch method {
		case "resources/read":
			return fmt.Sprintf("读取 MCP 资源 %s（服务器 %s）", field(args, "uri"), server)
		case "prompts/get":
			return fmt.Sprintf("获取 MCP 提示词 %s（服务器 %s）", field(args, "name"), server)
		}
		b, _ := json.Marshal(args)
		return fmt.Sprintf("MCP %s.%s\n%.2000s", server, name, b)
	}
	t.Run = func(ctx context.Context, args object) string {
		params, key, empty := object{"name": name, "arguments": args}, "content", "（MCP 工具无文本输出）"
		switch method {
		case "resources/read":
			params, key, empty = object{"uri": field(args, "uri")}, "contents", "（资源无文本内容）"
		case "prompts/get":
			values, _ := args["arguments"].(object)
			if values == nil {
				values = object{}
			}
			params, key, empty = object{"name": field(args, "name"), "arguments": values}, "messages", "（提示词未生成文本）"
		}
		result, err := c.request(ctx, method, params, time.Minute)
		if err != nil {
			return "错误：" + err.Error()
		}
		var lines []string
		for _, item := range records(result[key]) {
			if key == "messages" {
				item, _ = item["content"].(object)
			}
			text, ok := item["text"].(string)
			if !ok {
				b, _ := json.Marshal(item)
				text = string(b)
			}
			lines = append(lines, text)
		}
		if text := strings.Join(lines, "\n"); text != "" {
			return text
		}
		return empty
	}
	return t
}

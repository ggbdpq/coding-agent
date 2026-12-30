package shell

import (
	"encoding/json"
	"errors"
	"gcode/internal/core"
	"gcode/internal/kernel"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func webWrite(file string, data []byte) error {
	// Windows 对目录只读属性仍可能允许新建文件。遵守显式只读标记，
	// 让暂存写入和内存发布在各平台保持相同的失败语义。
	dir, err := os.Stat(filepath.Dir(file))
	if err != nil {
		return err
	}
	if dir.Mode().Perm()&0222 == 0 {
		return os.ErrPermission
	}
	f, err := os.CreateTemp(filepath.Dir(file), ".gcode-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), file)
}

func profileKeys(config extraMap) []string {
	var keys []string
	for _, p := range extraList(config["modelProfiles"]) {
		if key := webText(p, "apiKey"); key != "" {
			keys = append(keys, key)
		}
	}
	return keys
}

func webDirectory(path string) string {
	if !filepath.IsAbs(path) {
		return ""
	}
	full, err := core.CheckedPath(filepath.Clean(path))
	if err != nil {
		return ""
	}
	info, err := os.Stat(full)
	if err != nil || !info.IsDir() {
		return ""
	}
	return full
}
func webStrings(v any) []string {
	out := []string{}
	switch raw := v.(type) {
	case []string:
		out = append(out, raw...)
	case []any:
		for _, e := range raw {
			if str, ok := e.(string); ok {
				out = append(out, str)
			}
		}
	}
	return out
}
func webProtocol(p kernel.Protocol) string {
	if p == "" {
		return "auto"
	}
	return string(p)
}
func (s *webServer) ready() bool {
	c := s.app.Config
	return c.Workspace != "" && c.APIKey != "" && c.BaseURL != "" && c.Model != "" && c.ConfigError == ""
}

func (s *webServer) loadSettings() {
	c := s.app.Config
	s.extra.diskModel = extraMap{}
	if c.InvalidFile {
		s.extra.invalidConfig = true
		return
	}
	data, err := os.ReadFile(filepath.Join(c.GocodeDir, "config.json"))
	if err == nil {
		if json.Unmarshal(data, &s.config) != nil || s.config == nil {
			s.config = map[string]any{}
			s.extra.invalidConfig = true
			c.ConfigError = "无法读取模型配置"
			return
		}
		s.rememberDiskModel(s.config)
		for _, p := range extraList(s.config["modelProfiles"]) {
			if _, ok := p["apiKey"].(string); !ok {
				continue
			}
			key, err := kernel.UnprotectAPIKey(webText(p, "apiKey"))
			if err != nil {
				s.extra.invalidConfig = true
				delete(s.config, "modelProfiles")
				delete(s.config, "activeModelProfileId")
				c.ConfigError = "无法读取模型档案密钥"
				return
			}
			p["apiKey"] = key
		}
		if path := webText(s.config, "workspace"); path != "" {
			c.Workspace = webDirectory(path)
			if c.Workspace != "" && os.Chdir(c.Workspace) != nil {
				c.Workspace = ""
			}
			if c.Workspace == "" {
				c.ConfigError = "上次项目目录不可用，请重新选择项目"
			}
		}
	}
	// 内存使用解密后的活动配置，快照与导出永远只给出密钥是否存在。
	s.config["apiKey"] = c.APIKey
	s.config["baseUrl"] = c.BaseURL
	s.config["model"] = c.Model
	s.config["protocol"] = string(c.Protocol)
	s.config["contextLimit"] = c.ContextLimit
	s.restoreProfiles()
	c.ProfileKeys = profileKeys(s.config)
	if c.APIKey != "" && c.BaseURL != "" && c.Model != "" && c.ConfigError == "" {
		provider, err := kernel.SelectProvider(c, s.app.Registry)
		if err != nil {
			c.ConfigError = "无法选择模型协议"
			return
		}
		s.app.Provider = provider
	}
}

func (s *webServer) save(patch map[string]any) error {
	return s.saveSettings(patch, nil)
}
func (s *webServer) saveSettings(patch map[string]any, selected *webHistory) error {
	_, modelUpdate := patch["apiKey"]
	if s.extra.invalidConfig && (!modelUpdate || webText(patch, "apiKey") == "") {
		return errors.New("配置损坏，请在模型设置中重新保存")
	}
	next := maps.Clone(s.config)
	maps.Copy(next, patch)
	c := *s.app.Config
	c.InvalidFile = false
	c.BaseURL = webText(next, "baseUrl")
	c.APIKey = webText(next, "apiKey")
	c.Model = webText(next, "model")
	c.Protocol = kernel.Protocol(webText(next, "protocol"))
	if c.Protocol == "auto" {
		c.Protocol = ""
		next["protocol"] = ""
	}
	if v := webInt(next["contextLimit"]); v > 0 {
		c.ContextLimit = v
	}
	if v, ok := patch["workspace"].(string); ok {
		c.Workspace = v
	}
	if v, ok := patch["approval"].(string); ok {
		c.Approval = v
	}
	if v, ok := patch["allowWriteDirs"]; ok {
		c.AllowWriteDirs = webStrings(v)
	}
	provider := s.app.Provider
	c.ProfileKeys = profileKeys(next)
	if c.APIKey != "" && c.BaseURL != "" && c.Model != "" {
		if !strings.Contains(c.ConfigError, "项目目录不可用") || patch["workspace"] != nil {
			c.ConfigError = ""
		}
		var err error
		provider, err = kernel.SelectProvider(&c, s.app.Registry)
		if err != nil {
			return errors.New("无法选择模型协议")
		}
	}
	disk := maps.Clone(next)
	var err error
	if modelUpdate {
		disk["apiKey"], err = kernel.ProtectAPIKey(c.APIKey)
		if err != nil {
			return err
		}
	} else {
		// 偏好、技能等设置与模型无关，不能把临时环境凭证写入配置文件。
		for _, k := range savedModelKeys {
			delete(disk, k)
		}
		maps.Copy(disk, s.extra.diskModel)
	}
	if profiles, ok := next["modelProfiles"]; ok {
		list := []any{}
		for _, item := range extraList(profiles) {
			p := maps.Clone(item)
			p["apiKey"], err = kernel.ProtectAPIKey(webText(p, "apiKey"))
			if err != nil {
				return err
			}
			list = append(list, p)
		}
		disk["modelProfiles"] = list
	}
	data, err := json.MarshalIndent(disk, "", "  ")
	if err != nil {
		return err
	}
	before := s.app.Config.Workspace
	changed := before != c.Workspace
	oldDir, _ := os.Getwd()
	var history *webHistory
	if changed {
		if selected == nil {
			selected = s.recent(c.Workspace)
		}
		history, err = s.publishHistory(c.Workspace, selected)
		if err != nil {
			return err
		}
		if err = os.Chdir(c.Workspace); err != nil {
			os.Remove(history.file)
			return err
		}
	}
	if err = webWrite(filepath.Join(c.GocodeDir, "config.json"), data); err != nil {
		if changed {
			_ = os.Chdir(oldDir)
			os.Remove(history.file)
		}
		return err
	}
	s.config = next
	s.rememberDiskModel(disk)
	s.extra.invalidConfig = false
	// 偏好设置等允许在模型运行中保存，不能并发替换运行中的配置。
	if !s.busy {
		s.app.Config = &c
		s.app.Provider = provider
	}
	if _, ok := patch["approval"]; ok {
		s.yolo = c.Approval == "never"
		s.app.Yolo.Value = s.yolo
	}
	if changed {
		s.useHistory(history)
	}
	return nil
}

func (s *webServer) projectPatch(path, op string, archived bool) map[string]any {
	remove := func(key string) []string {
		return slices.DeleteFunc(webStrings(s.config[key]), func(p string) bool { return p == path })
	}
	recent, old := remove("projects"), remove("archivedProjects")
	if current := s.app.Config.Workspace; current != "" && current != path && !slices.Contains(recent, current) {
		recent = append([]string{current}, recent...)
	}
	if op != "projects/remove" {
		if archived {
			old = append([]string{path}, old...)
		} else {
			recent = append([]string{path}, recent...)
		}
	}
	patch := map[string]any{"projects": recent, "archivedProjects": old}
	if op == "workspace" {
		patch["workspace"] = path
	}
	return patch
}

func (s *webServer) configPatch(body map[string]any) (map[string]any, error) {
	patch := map[string]any{}
	if _, ok := body["workspace"]; ok {
		path := webDirectory(webText(body, "workspace"))
		if path == "" {
			return nil, errors.New("项目须为有效的绝对目录")
		}
		patch = s.projectPatch(path, "workspace", false)
	}
	for _, key := range []string{"beforeTurn", "afterTurn"} {
		if v, ok := body[key]; ok {
			cmd, ok := v.(string)
			if !ok || stringLength(strings.TrimSpace(cmd)) > 2000 {
				return nil, errors.New("钩子须为不超过 2000 字符的命令")
			}
			patch[key] = strings.TrimSpace(cmd)
		}
	}
	if v, ok := body["approval"]; ok {
		if v != "normal" && v != "never" {
			return nil, errors.New("默认审批须为 normal 或 never")
		}
		patch["approval"] = v
	}
	if v, ok := body["allowWriteDirs"]; ok {
		dirs, ok := v.([]any)
		if !ok {
			return nil, errors.New("免审批目录须为目录列表")
		}
		valid := []string{}
		for _, d := range dirs {
			path, _ := d.(string)
			path = webDirectory(path)
			if path == "" {
				return nil, errors.New("无效的免审批目录")
			}
			if !slices.Contains(valid, path) {
				valid = append(valid, path)
			}
		}
		patch["allowWriteDirs"] = valid
	}
	c := s.app.Config
	values := map[string]string{"model": c.Model, "baseUrl": c.BaseURL, "protocol": webProtocol(c.Protocol), "apiKey": c.APIKey}
	limit := c.ContextLimit
	changed := false
	for k := range values {
		if v, ok := body[k]; ok {
			val, ok := v.(string)
			if !ok {
				return nil, errors.New("模型配置字段须为文本")
			}
			val = strings.TrimSpace(val)
			if k != "apiKey" || val != "" {
				values[k] = val
			}
			changed = true
		}
	}
	if v, ok := body["contextLimit"]; ok {
		n, ok := v.(float64)
		if !ok || n <= 0 || n > 9007199254740991 || float64(int(n)) != n {
			return nil, errors.New("上下文上限须为正整数")
		}
		limit = int(n)
		changed = true
	}
	if !changed {
		return patch, nil
	}
	endpoint := strings.TrimRight(values["baseUrl"], "/")
	if endpoint != strings.TrimRight(c.BaseURL, "/") && strings.TrimSpace(webText(body, "apiKey")) == "" {
		return nil, errors.New("更换模型端点须重新填写 API Key")
	}
	if endpoint == "" || values["model"] == "" || values["apiKey"] == "" {
		return nil, errors.New("请填写 API Key、端点和模型")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, errors.New("模型端点须为不含用户名和密码的 HTTP(S) 地址")
	}
	switch values["protocol"] {
	case "auto", "":
		values["protocol"] = ""
	case "openai", "anthropic":
	default:
		return nil, errors.New("协议须为 auto、openai 或 anthropic")
	}
	values["baseUrl"] = endpoint
	for k, v := range values {
		patch[k] = v
	}
	patch["contextLimit"] = limit
	updateActiveProfile(s.config, patch)
	return patch, nil
}

func (s *webServer) snapshot() map[string]any {
	c := s.app.Config
	current := s.current()
	sessions, projects, archived, pending := []any{}, []any{}, []any{}, []any{}
	counts := map[string]int{}
	previews := map[string][]map[string]any{}
	for _, h := range s.histories() {
		if h.label != "" {
			counts[h.cwd]++
			if c.Desktop && h.cwd != c.Workspace {
				previews[h.cwd] = append(previews[h.cwd], s.sessionSummary(h, true))
			}
		}
		if h.cwd == c.Workspace && h.cwd != "" && (h == current || h.label != "") {
			sessions = append(sessions, s.sessionSummary(h, false))
		}
	}
	old := webStrings(s.config["archivedProjects"])
	seen := map[string]bool{}
	for _, path := range append(append(webStrings(s.config["projects"]), old...), c.Workspace) {
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		available := webDirectory(path) != ""
		project := map[string]any{"name": filepath.Base(path), "path": path, "available": available, "sessionCount": counts[path]}
		if path != c.Workspace && slices.Contains(old, path) {
			archived = append(archived, project)
		} else {
			if c.Desktop && path != c.Workspace && available {
				// 与当前 sessions 一致，空项目也返回数组而非 null。
				project["sessions"] = append([]map[string]any{}, previews[path]...)
			}
			projects = append(projects, project)
		}
	}
	for _, p := range s.pending {
		pending = append(pending, p.request)
	}
	state := s.extraState()
	caps, _ := state["capabilities"].(map[string]any)
	if caps == nil {
		caps = map[string]any{}
		state["capabilities"] = caps
	}
	tools, commands := []any{}, []any{}
	for _, t := range append(s.app.Registry.Tools(), s.extra.mcp.Tools(mcpServers(s.config))...) {
		tools = append(tools, map[string]string{"name": t.Name, "description": t.Description})
	}
	for _, cmd := range s.app.Registry.Commands() {
		commands = append(commands, map[string]string{"name": cmd.Name, "usage": cmd.Usage, "description": cmd.Summary})
	}
	caps["tools"] = tools
	caps["commands"] = commands
	messages := current.messages
	if messages == nil {
		messages = []kernel.ChatMessage{}
	}
	activity := current.activity
	if activity == nil {
		activity = []map[string]any{}
	}
	maps.Copy(state, map[string]any{"ready": s.ready(), "projects": projects, "archivedProjects": archived, "version": kernel.Version, "dataDir": c.GocodeDir,
		"config":           map[string]any{"baseUrl": c.BaseURL, "model": c.Model, "protocol": webProtocol(c.Protocol), "contextLimit": c.ContextLimit, "workspace": c.Workspace, "hasApiKey": c.APIKey != "", "approval": c.Approval, "allowWriteDirs": webStrings(c.AllowWriteDirs), "beforeTurn": webText(s.config, "beforeTurn"), "afterTurn": webText(s.config, "afterTurn")},
		"currentSessionId": s.sessionID, "title": current.title(), "sessions": sessions, "messages": messages, "activity": activity, "status": s.status, "busy": s.busy,
		"queued": s.queued, "queueOwner": s.owner, "yolo": s.yolo, "planMode": s.plan, "pending": pending, "usage": current.usage(), "turnId": s.turnID, "seq": s.seq})
	s.addStateErrors(state)

	return state
}

func (s *webServer) addStateErrors(state map[string]any) {
	c := s.app.Config
	if c.ConfigError != "" {
		state["configError"] = c.ConfigError
	}

	if c.Desktop && s.pinnedSessions.ids == nil {
		state["pinError"] = true
	}

	if c.Desktop && s.archivedSessions.ids == nil {
		state["archiveError"] = true
	}

	if s.storageError != "" {
		state["storageError"] = s.storageError
	}
}

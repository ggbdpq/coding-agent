package shell

import (
	"fmt"
	"maps"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func preferences(config extraMap) extraMap {
	prefs := extraMap{"theme": "system", "fontSize": float64(16), "enterToSend": true}
	saved, _ := config["preferences"].(extraMap)
	for k := range prefs {
		if v, ok := saved[k]; ok {
			prefs[k] = v
		}
	}
	return prefs
}
func (s *webServer) savePreferences(body extraMap) (int, any) {
	prefs := preferences(s.config)
	for k := range prefs {
		if v, ok := body[k]; ok {
			prefs[k] = v
		}
	}
	_, boolOK := prefs["enterToSend"].(bool)
	theme := webText(prefs, "theme")
	size, _ := prefs["fontSize"].(float64)
	if !boolOK || (size != 14 && size != 16 && size != 18) || (theme != "dark" && theme != "light" && theme != "system") {
		return webError(400, "外观须为 system、dark 或 light，字号为 14、16 或 18，发送习惯须为布尔值")
	}
	return s.extraSave(extraMap{"preferences": prefs}, nil)
}

func safeProfiles(config extraMap, export bool) []extraMap {
	out := []extraMap{}
	for _, p := range extraList(config["modelProfiles"]) {
		protocol := webText(p, "protocol")
		if protocol == "" {
			protocol = "auto"
		}
		entry := extraMap{"name": p["name"], "baseUrl": p["baseUrl"], "protocol": protocol, "model": p["model"], "contextLimit": p["contextLimit"], "hasApiKey": webText(p, "apiKey") != "" || webText(p, "keyRef") != ""}
		if !export {
			entry["id"] = p["id"]
		}
		out = append(out, entry)
	}
	return out
}

var modelKeys = []string{"baseUrl", "model", "apiKey", "contextLimit", "protocol"}
var savedModelKeys = append(modelKeys, "activeModelProfileId")

func (s *webServer) rememberDiskModel(data extraMap) {
	clear(s.extra.diskModel)
	for _, k := range savedModelKeys {
		if v, exists := data[k]; exists {
			s.extra.diskModel[k] = v
		}
	}
}

func updateActiveProfile(config, patch extraMap) {
	profiles := extraList(config["modelProfiles"])
	i := extraIndex(profiles, webText(config, "activeModelProfileId"))
	if i < 0 {
		return
	}
	p := maps.Clone(profiles[i])
	for _, k := range modelKeys {
		if v, ok := patch[k]; ok {
			p[k] = v
		}
	}
	if webText(p, "protocol") == "" {
		delete(p, "protocol")
	}
	profiles[i] = p
	patch["modelProfiles"] = extraArray(profiles)
}

// 当前有效配置可能来自环境变量。只在全部模型字段一致时沿用活动档案，
// 防止环境覆盖后的修改串写回档案。损坏项在重新保存前不参与选择或导出。
func (s *webServer) restoreProfiles() {
	c := s.app.Config
	active := webText(s.config, "activeModelProfileId")
	raw, exists := s.config["modelProfiles"]
	if !exists && s.config["activeModelProfileId"] == nil {
		return
	}
	items, ok := raw.([]any)
	profiles := extraList(raw)
	valid := ok && len(items) == len(profiles)
	seen := map[string]bool{}
	for _, p := range profiles {
		id := webText(p, "id")
		_, keyOK := p["apiKey"].(string)
		_, limitOK := p["contextLimit"].(float64)
		protocol, present := p["protocol"]
		if strings.TrimSpace(id) == "" || seen[id] || trimmed(p, "name") == "" || trimmed(p, "model") == "" ||
			!keyOK || !limitOK || positiveInteger(p["contextLimit"]) == 0 || !httpEndpoint(webText(p, "baseUrl")) ||
			present && (protocol != "openai" && protocol != "anthropic") {
			valid = false
			break
		}
		seen[id] = true
	}
	if !valid || s.config["activeModelProfileId"] != nil && !seen[active] {
		s.extra.invalidConfig = true
		delete(s.config, "modelProfiles")
		delete(s.config, "activeModelProfileId")
		c.ConfigError = "config.json 的格式或字段无效，请在模型设置中重新保存"
		return
	}
	if i := extraIndex(profiles, active); i >= 0 {
		p := profiles[i]
		if p["apiKey"] != c.APIKey || p["baseUrl"] != c.BaseURL || p["model"] != c.Model ||
			webText(p, "protocol") != string(c.Protocol) || webInt(p["contextLimit"]) != c.ContextLimit {
			delete(s.config, "activeModelProfileId")
		}
	}
}

func positiveInteger(v any) int {
	n, err := strconv.ParseFloat(fmt.Sprint(v), 64)
	if err != nil || n <= 0 || n > 9007199254740991 || float64(int(n)) != n {
		return 0
	}
	return int(n)
}
func httpEndpoint(text string) bool {
	u, err := url.Parse(text)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}

const badProfileName = "配置名称须为 1 至 80 个字符"
const badProtocol = "协议须为 auto、openai 或 anthropic"
const badLimit = "上下文上限须为正整数"
const badEndpoint = "端点须为不含用户名和密码的 HTTP(S) 地址"

func (s *webServer) importProfiles(body extraMap, profiles []extraMap) (int, any) {
	entries, _ := body["profiles"].([]any)
	if len(entries) == 0 || len(entries) > 50 {
		return webError(400, "导入内容须为 1–50 个模型配置的数组")
	}
	existing := map[string]bool{strings.TrimRight(s.app.Config.BaseURL, "/"): true}
	for _, p := range profiles {
		existing[strings.TrimRight(webText(p, "baseUrl"), "/")] = true
	}
	skipped := []string{}
	for _, raw := range entries {
		entry, _ := raw.(extraMap)
		name, endpoint, model, protocol := trimmed(entry, "name"), strings.TrimRight(trimmed(entry, "baseUrl"), "/"), trimmed(entry, "model"), webText(entry, "protocol")
		limit := s.app.Config.ContextLimit
		if entry["contextLimit"] != nil {
			limit = positiveInteger(entry["contextLimit"])
		}
		var msg string
		switch {
		case name == "" || stringLength(name) > 80:
			msg = badProfileName
		case !httpEndpoint(endpoint):
			msg = badEndpoint
		case existing[endpoint]:
			msg = "端点已存在"
		case model == "":
			msg = "模型不能为空"
		case protocol != "" && protocol != "auto" && protocol != "openai" && protocol != "anthropic":
			msg = badProtocol
		case limit <= 0:
			msg = badLimit
		}
		if msg != "" {
			if name == "" {
				name = "未命名"
			}
			skipped = append(skipped, name+"："+msg)
			continue
		}
		p := extraMap{"id": extraID(), "name": name, "baseUrl": endpoint, "model": model, "apiKey": "", "contextLimit": limit}
		if protocol != "" && protocol != "auto" {
			p["protocol"] = protocol
		}
		profiles = append(profiles, p)
		existing[endpoint] = true
	}
	return s.extraSave(extraMap{"modelProfiles": extraArray(profiles)}, extraMap{"imported": len(entries) - len(skipped), "skipped": skipped})
}

func (s *webServer) profileValues(body, previous extraMap) (extraMap, string) {
	name := trimmed(body, "name")
	if name == "" || stringLength(name) > 80 {
		return nil, badProfileName
	}
	useKey, ok := body["useActiveKey"].(bool)
	if _, present := body["useActiveKey"]; present && !ok {
		return nil, "沿用当前凭证须为布尔值"
	}
	if source, exists := body["sourceModelProfileId"]; useKey && (!exists || source != s.config["activeModelProfileId"]) {
		return nil, "活动配置已改变，请重新填写密钥"
	}
	cfg := s.app.Config
	explicit := trimmed(body, "apiKey")
	if useKey {
		if cfg.APIKey == "" || strings.TrimRight(trimmed(body, "baseUrl"), "/") != cfg.BaseURL {
			return nil, "只有相同端点可以明确沿用当前凭证"
		}
		if explicit == "" {
			explicit = cfg.APIKey
		}
	}
	p := extraMap{"name": name, "contextLimit": cfg.ContextLimit}
	for _, k := range []string{"baseUrl", "model", "protocol", "apiKey"} {
		if _, exists := body[k]; exists {
			if _, ok := body[k].(string); !ok {
				if k == "apiKey" {
					return nil, "API Key 须为文本"
				}
				return nil, "模型配置字段须为文本"
			}
			p[k] = trimmed(body, k)
		} else {
			p[k] = webText(previous, k)
		}
	}
	endpoint := strings.TrimRight(webText(p, "baseUrl"), "/")
	if endpoint != strings.TrimRight(webText(previous, "baseUrl"), "/") && explicit == "" {
		return nil, "更换模型端点须重新填写 API Key"
	}
	if explicit == "" {
		explicit = webText(previous, "apiKey")
	}
	if endpoint == "" || p["model"] == "" || explicit == "" {
		return nil, "请填写 API Key、端点和模型"
	}
	if !httpEndpoint(endpoint) {
		if parsed, err := url.Parse(endpoint); err != nil || !parsed.IsAbs() {
			return nil, "模型端点须为有效的 HTTP(S) 地址"
		}
		return nil, "模型" + badEndpoint
	}
	p["baseUrl"], p["apiKey"] = endpoint, explicit
	switch p["protocol"] {
	case "auto", "":
		delete(p, "protocol")
	case "openai", "anthropic":
	default:
		return nil, badProtocol
	}
	if previous["contextLimit"] != nil {
		p["contextLimit"] = previous["contextLimit"]
	}
	if body["contextLimit"] != nil {
		p["contextLimit"] = body["contextLimit"]
	}
	limit := positiveInteger(p["contextLimit"])
	if limit == 0 {
		return nil, badLimit
	}
	p["contextLimit"] = limit
	p["id"] = previous["id"]
	if p["id"] == nil {
		p["id"] = extraID()
	}
	return p, ""
}

func (s *webServer) profileRoute(path string, body extraMap) (int, any) {
	if path == "model-profiles/export" {
		return 200, extraMap{"exportedAt": time.Now().UTC().Format(time.RFC3339Nano), "profiles": safeProfiles(s.config, true)}
	}
	if s.busy {
		action := map[string]string{"preferences": "修改设置", "model-profiles/save": "修改模型配置", "model-profiles/select": "切换模型配置", "model-profiles/delete": "删除模型配置", "model-profiles/import": "导入模型配置"}[path]
		return webError(409, "任务运行期间不能"+action)
	}
	profiles := extraList(s.config["modelProfiles"])
	if path == "preferences" {
		return s.savePreferences(body)
	}
	if path == "model-profiles/import" {
		return s.importProfiles(body, profiles)
	}
	id, present := body["id"]
	idx := extraIndex(profiles, webText(body, "id"))
	var p extraMap
	if idx >= 0 {
		p = profiles[idx]
	} else if present || path != "model-profiles/save" {
		return webError(400, "模型配置不存在")
	}
	if path == "model-profiles/delete" {
		if id == s.config["activeModelProfileId"] {
			return webError(400, "正在使用的模型配置不能删除，请先切换到其他配置")
		}
		return s.extraSave(extraMap{"modelProfiles": extraArray(append(profiles[:idx], profiles[idx+1:]...))}, nil)
	}
	if path == "model-profiles/save" {
		var msg string
		p, msg = s.profileValues(body, p)
		if msg != "" {
			return webError(400, msg)
		}
		if idx < 0 {
			profiles = append(profiles, p)
		} else {
			profiles[idx] = p
		}
	}
	patch := extraMap{"modelProfiles": extraArray(profiles), "activeModelProfileId": p["id"]}
	for _, k := range modelKeys {
		patch[k] = p[k]
	}
	return s.extraSave(patch, nil)
}

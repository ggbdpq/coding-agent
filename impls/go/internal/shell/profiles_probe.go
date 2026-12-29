package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"gcode/internal/kernel"
)

func (s *webServer) probe(path string) (int, any) {
	if s.busy {
		return webError(409, "任务运行期间不能"+map[string]string{"model/test": "测试模型连接", "model/discover": "获取模型列表", "usage/balance": "查询账户余额"}[path])
	}
	cfg := s.app.Config
	if cfg.APIKey == "" || cfg.BaseURL == "" || cfg.Model == "" {
		if path == "model/test" && strings.Contains(cfg.ConfigError, "钥匙串") {
			return webError(400, cfg.ConfigError)
		}
		return webError(400, "请先保存有效的模型配置")
	}
	ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
	defer cancel()
	if path == "model/test" {
		if s.app.Provider == nil {
			return webError(400, "请先保存有效的模型配置")
		}
		previous := s.status
		s.busy, s.status, s.abort = true, "running", cancel
		s.sendState()
		provider := s.app.Provider
		started := time.Now()
		s.mu.Unlock()
		usage := map[string]int{"prompt_tokens": 0, "completion_tokens": 0}
		result, err := provider.Chat(ctx, []kernel.ChatMessage{{Role: "user", Content: kernel.StrPtr("Reply with OK.")}}, kernel.ChatOptions{OnUsage: func(u kernel.Usage) {
			usage["prompt_tokens"] += u.PromptTokens
			usage["completion_tokens"] += u.CompletionTokens
		}})
		s.mu.Lock()
		s.busy, s.status, s.abort = false, previous, nil
		s.sendState()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return webError(408, "连接测试超时（10 秒）")
		}
		if ctx.Err() != nil {
			return webError(499, "已取消连接测试")
		}
		if err != nil {
			return s.extraFailure(502, err)
		}
		if strings.TrimSpace(result.Message.Text()) == "" {
			return webError(502, "模型未返回文本，请检查模型与协议")
		}
		return 200, extraMap{"ok": true, "elapsedMs": time.Since(started).Milliseconds(), "usage": usage}
	}
	anthropic := cfg.Protocol == kernel.ProtocolAnthropic || cfg.Protocol == "" && strings.Contains(cfg.BaseURL, "/anthropic")
	balance := path == "usage/balance"
	if balance && (anthropic || strings.Contains(cfg.BaseURL, "/anthropic")) {
		return webError(400, "当前端点为 Anthropic 协议，服务商未提供余额查询接口")
	}
	keys := []string{cfg.APIKey}
	for _, p := range extraList(s.config["modelProfiles"]) {
		keys = append(keys, webText(p, "apiKey"))
	}
	slices.SortFunc(keys, func(a, b string) int { return len(b) - len(a) })
	s.mu.Unlock()
	body, err := getModelInfo(ctx, cfg.BaseURL, cfg.APIKey, anthropic, balance)
	s.mu.Lock()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		if balance {
			return webError(504, "查询账户余额超时（10 秒）")
		}
		return webError(504, "获取模型列表超时（10 秒）")
	}
	if err != nil {
		msg := err.Error()
		for _, key := range keys {
			if key != "" {
				msg = strings.ReplaceAll(msg, key, "[凭证已隐藏]")
			}
		}
		return s.extraFailure(502, errors.New(msg))
	}
	if balance {
		entries := extraList(body["balance_infos"])
		if len(entries) == 0 {
			return webError(502, "端点未返回可识别的余额信息")
		}
		entry := entries[0]
		total, ok := entry["total_balance"].(string)
		if !ok {
			return webError(502, "端点未返回可识别的余额信息")
		}
		info := extraMap{"isAvailable": body["is_available"] == true, "currency": webText(entry, "currency"), "totalBalance": total, "grantedBalance": nil, "toppedUpBalance": nil}
		for key, field := range map[string]string{"granted_balance": "grantedBalance", "topped_up_balance": "toppedUpBalance"} {
			if val, ok := entry[key].(string); ok {
				info[field] = val
			}
		}
		return 200, extraMap{"balance": info, "checkedAt": time.Now().UTC().Format(time.RFC3339Nano)}
	}
	ids := []string{}
	for _, entry := range extraList(body["data"]) {
		if id := entry["id"]; id != nil && id != "" {
			ids = append(ids, fmt.Sprint(id))
		}
	}
	slices.Sort(ids)
	return 200, extraMap{"models": slices.Compact(ids)}
}

func getModelInfo(ctx context.Context, base, key string, anthropic, balance bool) (extraMap, error) {
	suffix := "/models"
	if balance {
		suffix = "/user/balance"
	} else if anthropic {
		suffix = "/v1/models"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+suffix, nil)
	if err != nil {
		return nil, errors.New("模型端点无效")
	}
	if anthropic {
		req.Header.Set("x-api-key", key)
		req.Header.Set("anthropic-version", "2023-06-01")
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("无法连接模型端点")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, (4<<20)+1))
	if err != nil || len(data) > 4<<20 {
		return nil, errors.New("读取模型响应失败或响应过大")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		if len(data) == 0 {
			data = []byte(http.StatusText(res.StatusCode))
		}
		return nil, fmt.Errorf("HTTP %d：%s", res.StatusCode, string(data))
	}
	var body extraMap
	if err := json.Unmarshal(data, &body); err != nil {
		return nil, errors.New("模型端点未返回有效 JSON")
	}
	return body, nil
}

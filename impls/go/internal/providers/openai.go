// OpenAI 兼容 /chat/completions 客户端 + 对应 provider 插件（兜底：Matches 恒真）。
// 只支持流式——coding agent 的体感底线，也顺便让工具调用前的等待可见。
// SSE 手写解析：bufio 逐行接水，按 \n\n 分事件；tool_calls 按 index 分槽拼装 arguments 碎片。
package providers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"gcode/internal/kernel"
	"io"
	"net/http"
	"slices"
	"sort"
	"strings"
)

// OpenAIProvider OpenAI 兼容协议客户端。
type OpenAIProvider struct {
	baseURL string
	apiKey  string
	config  *kernel.Config
	model   string
	client  *http.Client
}

// NewOpenAI 构造客户端。
func NewOpenAI(baseURL, apiKey, model string) *OpenAIProvider {
	return &OpenAIProvider{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		model:   model,
		client:  modelHTTPClient(),
	}
}

// openaiStreamOptions 请求扩展（R5）：include_usage 让服务端在流末尾补一个带
// usage 的分片（该分片 choices 为空）。
type openaiStreamOptions struct {
	IncludeUsage bool `json:"include_usage"`
}

// openaiRequest /chat/completions 请求体。
type openaiRequest struct {
	Model         string               `json:"model"`
	Messages      []kernel.ChatMessage `json:"messages"`
	Tools         []kernel.ToolSchema  `json:"tools,omitempty"`
	Stream        bool                 `json:"stream"`
	StreamOptions *openaiStreamOptions `json:"stream_options,omitempty"`
}

// openaiChunk 流式响应分片的形状（只取关心的字段）。
type openaiChunk struct {
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
	// usage 随流末尾分片到达（stream_options.include_usage），此时 choices 常为空
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
	Choices []struct {
		FinishReason string `json:"finish_reason"`
		Delta        struct {
			Content   string `json:"content"`
			ToolCalls []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
}

type callSlot struct {
	id   string
	name string
	args string
}

// Chat 最多 3 次尝试；仅首字节前可重试（流已开始的中断不重试，避免内容重复）。
func (p *OpenAIProvider) Chat(ctx context.Context, messages []kernel.ChatMessage, opts kernel.ChatOptions) (kernel.CompletionResult, error) {
	return WithRetry(ctx, func() (kernel.CompletionResult, error) {
		return p.attempt(ctx, messages, opts)
	})
}

func (p *OpenAIProvider) attempt(ctx context.Context, messages []kernel.ChatMessage, opts kernel.ChatOptions) (kernel.CompletionResult, error) {
	body, err := json.Marshal(openaiRequest{
		Model:         p.model,
		Messages:      messages,
		Tools:         opts.Tools,
		Stream:        true,
		StreamOptions: &openaiStreamOptions{IncludeUsage: true},
	})
	if err != nil {
		return kernel.CompletionResult{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return kernel.CompletionResult{}, err
	}

	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", "Bearer "+p.apiKey)

	resp, err := p.client.Do(req)
	if err != nil {
		return kernel.CompletionResult{}, err // 网络层错误（url.Error 是 net.Error，可重试；ctx 取消不重试）
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return kernel.CompletionResult{}, httpStatusError(resp, errorKeys(p.apiKey, p.config))
	}

	// 流式增量装配：正文直接累加；工具调用按 index 分槽拼装碎片
	var content strings.Builder

	calls := map[int]*callSlot{}
	finish := ""
	done := false
	var usage kernel.Usage

	for data := range SSEData(ctx, resp.Body) {
		if data == "[DONE]" {
			done = true
			break
		}

		if err := ctx.Err(); err != nil {
			return kernel.CompletionResult{}, err // 流中用户中止：立即放弃，不返回半截消息
		}

		var chunk openaiChunk
		if json.Unmarshal([]byte(data), &chunk) != nil {
			continue // 非 JSON 行（注释、心跳）直接跳过
		}
		if chunk.Error != nil {
			return kernel.CompletionResult{}, errors.New("流内错误：" + redact(chunk.Error.Message, errorKeys(p.apiKey, p.config)))
		}
		if chunk.Usage != nil {
			// 服务可能先发用量，再挂起等待结束帧。及时结算逐项累计增量，重复帧不重计。
			delta := kernel.Usage{PromptTokens: max(0, chunk.Usage.PromptTokens-usage.PromptTokens), CompletionTokens: max(0, chunk.Usage.CompletionTokens-usage.CompletionTokens)}
			usage.PromptTokens += delta.PromptTokens
			usage.CompletionTokens += delta.CompletionTokens
			if opts.OnUsage != nil && delta != (kernel.Usage{}) {
				opts.OnUsage(delta)
			}
		}
		if len(chunk.Choices) == 0 {
			continue
		}

		if reason := chunk.Choices[0].FinishReason; reason != "" {
			finish = reason
		}
		delta := chunk.Choices[0].Delta
		if delta.Content != "" {
			content.WriteString(delta.Content)

			if opts.OnText != nil {
				opts.OnText(delta.Content)
			}
		}

		for _, tc := range delta.ToolCalls {
			slot := calls[tc.Index]
			if slot == nil {
				slot = &callSlot{}
				calls[tc.Index] = slot
			}

			if tc.ID != "" {
				slot.id = tc.ID
			}

			if tc.Function.Name != "" {
				slot.name += tc.Function.Name
			}

			if tc.Function.Arguments != "" {
				slot.args += tc.Function.Arguments
			}
		}
	}

	if err := ctx.Err(); err != nil {
		return kernel.CompletionResult{}, err
	}
	if !done && finish == "" {
		return kernel.CompletionResult{}, errors.New("模型流意外中断，未收到结束标记")
	}

	indexes := make([]int, 0, len(calls))
	for i := range calls {
		indexes = append(indexes, i)
	}

	sort.Ints(indexes)

	var toolCalls []kernel.ToolCall

	for _, i := range indexes {
		s := calls[i]

		id := s.id
		if id == "" {
			id = fmt.Sprintf("call_%d", i)
		}

		args := s.args
		if args == "" {
			args = "{}"
		}

		toolCalls = append(toolCalls, kernel.ToolCall{
			ID:       id,
			Type:     "function",
			Function: kernel.ToolCallFunction{Name: s.name, Arguments: args},
		})
	}

	msg := kernel.ChatMessage{Role: "assistant", Content: nilOrText(content.String()), ToolCalls: toolCalls}

	switch finish {
	case "function_call":
		finish = "tool_calls"
	case "tool_calls", "length", "stop", "content_filter":
	default:
		finish = "unknown"
	}
	return kernel.CompletionResult{Message: msg, FinishReason: finish}, nil
}

// nilOrText 空串 → nil（线格式 content:null，对齐 tcode 的 `content || null`）。
func nilOrText(s string) *string {
	if s == "" {
		return nil
	}

	return kernel.StrPtr(s)
}

func modelHTTPClient() *http.Client {
	return &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// 凭证有公共前缀时，先替换完整长串。不要修改活跃配置中的顺序。
func errorKeys(active string, cfg *kernel.Config) []string {
	keys := []string{active}
	if cfg != nil {
		keys = append(keys, cfg.ProfileKeys...)
	}
	slices.SortFunc(keys, func(a, b string) int { return len(b) - len(a) })
	return keys
}
func redact(s string, keys []string) string {
	for _, key := range keys {
		if key != "" {
			s = strings.ReplaceAll(s, key, "[凭证已隐藏]")
		}
	}
	return s
}

// 读取窗口必须容纳完整凭证，先脱敏再截取可显示的错误信息。
func httpStatusError(resp *http.Response, keys []string) error {
	brief := ""
	if data, err := io.ReadAll(io.LimitReader(resp.Body, 4096+int64(len(keys[0])))); err == nil {
		brief = redact(string(data), keys)
	}

	if r := []rune(brief); len(r) > 300 {
		brief = string(r[:300]) + "…"
	}

	msg := fmt.Sprintf("HTTP %d：%s", resp.StatusCode, brief)

	retryable := resp.StatusCode == 429 || resp.StatusCode >= 500
	if retryable {
		return &RetryableError{msg}
	}

	return errors.New(msg)
}

// OpenAIPlugin provider 插件：Matches 恒真，是兜底——清单里必须排在 provider 类的最后。
var OpenAIPlugin = &kernel.ProviderDef{
	Name:    "openai",
	Matches: func(string) bool { return true },
	Create: func(config *kernel.Config) kernel.ChatClient {
		client := NewOpenAI(config.BaseURL, config.APIKey, config.Model)
		client.config = config
		return client
	},
}

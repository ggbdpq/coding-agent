package providers

import (
	"context"
	"errors"
	"gcode/internal/kernel"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestRedactInactiveProfileLongestFirst(t *testing.T) {
	short := "active-secret-"
	long := short + strings.Repeat("long-secret-", 40)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "bad key "+long, 401) }))
	defer srv.Close()
	cfg := &kernel.Config{BaseURL: srv.URL, APIKey: short, Model: "m"}
	for _, plugin := range []*kernel.ProviderDef{OpenAIPlugin, AnthropicPlugin} {
		cfg.ProfileKeys = nil
		client := plugin.Create(cfg)
		cfg.ProfileKeys = []string{short, long}
		_, err := client.Chat(t.Context(), nil, kernel.ChatOptions{})
		if err == nil || strings.Contains(err.Error(), "long-secret-") || !strings.Contains(err.Error(), "bad key [凭证已隐藏]") {
			t.Errorf("协议 %s 需要先隐藏完整的非活动密钥", plugin.Name)
		}
	}
}

func TestRedactBeforeTruncation(t *testing.T) {
	key := "fixture-" + strings.Repeat("x", 5000)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "Bad key: "+key, 401) }))
	defer srv.Close()
	for _, client := range []kernel.ChatClient{NewOpenAI(srv.URL, key, "m"), NewAnthropic(srv.URL, key, "m")} {
		_, err := client.Chat(t.Context(), nil, kernel.ChatOptions{})
		if err == nil || strings.Contains(err.Error(), key[:100]) || !strings.Contains(err.Error(), "[凭证已隐藏]") {
			t.Errorf("协议 %T 未在截断前脱敏", client)
		}
	}
}

func TestOpenAIUsageBeforeDoneAndNoDuplicates(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		first := `{"choices":[],"usage":{"prompt_tokens":23,"completion_tokens":5}}`
		sseResponse(w, first, first, `{"choices":[],"usage":{"prompt_tokens":23,"completion_tokens":7}}`)
		<-r.Context().Done()
	}))
	defer srv.Close()
	var usage []kernel.Usage
	_, err := NewOpenAI(srv.URL, "k", "m").Chat(ctx, nil, kernel.ChatOptions{OnUsage: func(u kernel.Usage) {
		usage = append(usage, u)
		if len(usage) == 2 {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) || len(usage) != 2 || usage[0].PromptTokens != 23 || usage[0].CompletionTokens != 5 || usage[1].PromptTokens != 0 || usage[1].CompletionTokens != 2 {
		t.Errorf("用量应及时增量上报，got %v,err=%v", usage, err)
	}
}

func TestRetryOnlyBeforeStreaming(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if attempts.Add(1) == 1 {
			http.Error(w, "busy", 429)
			return
		}
		sseResponse(w, `{"choices":[{"delta":{"content":"已开始"}}]}`)
	}))
	defer srv.Close()
	_, err := NewOpenAI(srv.URL, "k", "m").Chat(t.Context(), nil, kernel.ChatOptions{})
	if err == nil || attempts.Load() != 2 {
		t.Fatalf("流中断不能重放，次数=%d err=%v", attempts.Load(), err)
	}
}
func TestNoRetryWhenCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	attempts := 0
	_, err := WithRetry(ctx, func() (kernel.CompletionResult, error) {
		attempts++
		cancel()
		return kernel.CompletionResult{}, &RetryableError{"busy"}
	})
	if attempts != 1 || err == nil {
		t.Errorf("取消后不能重试，次数=%d err=%v", attempts, err)
	}
}
func TestErrorAfterStreamIsNotSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sseResponse(w, `{"choices":[{"delta":{"content":"partial"}}]}`, `{"error":{"message":"upstream error"}}`, `[DONE]`)
	}))
	defer srv.Close()
	_, err := NewOpenAI(srv.URL, "k", "m").Chat(t.Context(), nil, kernel.ChatOptions{})
	if err == nil || errors.Is(err, context.Canceled) {
		t.Errorf("流中错误不能成功或当成取消：%v", err)
	}
}

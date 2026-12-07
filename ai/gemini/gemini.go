// Package gemini 提供 Google Gemini Decisions 接口（POST /v1beta/decisions）的标准客户端。
package gemini

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cockroachdb/errors"

	"github.com/runforyou-ai/tenon/ai"
)

const (
	defaultBaseURL = "https://generativelanguage.googleapis.com"
	maxErrBodySize = 64 << 10
	baseBackoff    = 500 * time.Millisecond
	maxBackoff     = 8 * time.Second
)

// Client 是 Google Gemini API 客户端，实现 ai.Decider。
type Client struct {
	model      string
	baseURL    string
	apiKey     string
	maxRetries int
	http       *http.Client
}

var _ ai.Decider = (*Client)(nil)

// Option 调整 Client 的构造选项。
type Option func(*Client)

// WithHTTPClient 设置发送 HTTP 请求使用的客户端。
func WithHTTPClient(hc *http.Client) Option {
	return func(c *Client) {
		if hc != nil {
			c.http = hc
		}
	}
}

// New 按 cfg 创建 Gemini 客户端。BaseURL 留空使用官方默认地址，末尾的 /v1beta 会自动剥离以避免重复拼接。
func New(cfg ai.ModelConfig, opts ...Option) *Client {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	base = strings.TrimSuffix(base, "/v1beta")
	if base == "" {
		base = defaultBaseURL
	}
	c := &Client{
		model:      cfg.Model,
		baseURL:    base,
		apiKey:     cfg.APIKey,
		maxRetries: cfg.Retries(),
		http:       http.DefaultClient,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}
	return c
}

// Model 返回配置的模型名称。
func (c *Client) Model() string { return c.model }

// post 向 Gemini API 发送 POST JSON 请求并解码响应，对可重试网络错误与状态码执行退避重试。
func (c *Client) post(ctx context.Context, path string, body any, out any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return errors.Wrap(err, "marshal request")
	}
	target := c.baseURL + path

	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(payload))
		if err != nil {
			return errors.Wrap(err, "build request")
		}
		req.Header.Set("Content-Type", "application/json")
		if c.apiKey != "" {
			req.Header.Set("x-goog-api-key", c.apiKey)
		}

		resp, err := c.http.Do(req)
		if err != nil {
			if attempt >= c.maxRetries || ctx.Err() != nil {
				return err
			}
			if waitErr := sleepRetry(ctx, retryDelay(attempt, nil)); waitErr != nil {
				return waitErr
			}
			continue
		}

		raw, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if readErr != nil {
			if attempt >= c.maxRetries || ctx.Err() != nil {
				return errors.Wrap(readErr, "read response")
			}
			if waitErr := sleepRetry(ctx, retryDelay(attempt, resp.Header)); waitErr != nil {
				return waitErr
			}
			continue
		}

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			if err := json.Unmarshal(raw, out); err != nil {
				return errors.Wrap(err, "decode response")
			}
			return nil
		}

		if isRetryableStatus(resp.StatusCode) && attempt < c.maxRetries && ctx.Err() == nil {
			if waitErr := sleepRetry(ctx, retryDelay(attempt, resp.Header)); waitErr != nil {
				return waitErr
			}
			continue
		}
		return statusError(resp.StatusCode, raw)
	}
}

func isRetryableStatus(code int) bool {
	return code == http.StatusRequestTimeout ||
		code == http.StatusConflict ||
		code == http.StatusTooManyRequests ||
		code >= http.StatusInternalServerError
}

func retryDelay(attempt int, h http.Header) time.Duration {
	if h != nil {
		if msStr := strings.TrimSpace(h.Get("Retry-After-Ms")); msStr != "" {
			if ms, err := strconv.Atoi(msStr); err == nil && ms >= 0 {
				return time.Duration(ms) * time.Millisecond
			}
		}
		if secStr := strings.TrimSpace(h.Get("Retry-After")); secStr != "" {
			if sec, err := strconv.Atoi(secStr); err == nil && sec >= 0 {
				return time.Duration(sec) * time.Second
			}
		}
	}
	d := baseBackoff << attempt
	if d > maxBackoff {
		return maxBackoff
	}
	return d
}

func sleepRetry(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func statusError(code int, raw []byte) error {
	trimmed := strings.TrimSpace(string(raw))
	if len(trimmed) > maxErrBodySize {
		trimmed = trimmed[:maxErrBodySize]
	}
	var env struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &env) == nil && strings.TrimSpace(env.Error.Message) != "" {
		return errors.Newf("HTTP %d: %s", code, strings.TrimSpace(env.Error.Message))
	}
	if trimmed == "" {
		return errors.Newf("HTTP %d", code)
	}
	return errors.Newf("HTTP %d: %s", code, trimmed)
}

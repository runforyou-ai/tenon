package mcpx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// RequestSigner 为发往远端 MCP 端点的每次 HTTP 请求附加鉴权头或签名。
type RequestSigner func(ctx context.Context, req *http.Request, body []byte) error

// ClientConfig 描述远端 Streamable HTTP MCP 服务的连接配置。
type ClientConfig struct {
	Endpoint      string        // 远端 Streamable HTTP MCP 端点 URL，必填
	HTTPClient    *http.Client  // 基础 HTTP 客户端，可选；调用方可传入带 SSRF 防护的 outbound 客户端
	ClientName    string        // 客户端名称，默认 tenon-mcp-client
	ClientVersion string        // 客户端版本，默认 1.0.0
	SignRequest   RequestSigner // 每次 HTTP 请求前执行的签名回调，可选
}

// ToolInfo 描述从远端 MCP 服务端发现的工具元信息。
type ToolInfo struct {
	Name            string         `json:"name"`
	Title           string         `json:"title,omitempty"`
	Description     string         `json:"description,omitempty"`
	InputSchema     map[string]any `json:"input_schema,omitempty"`
	ReadOnlyHint    bool           `json:"read_only_hint"`
	DestructiveHint bool           `json:"destructive_hint"`
}

// errToolCall 区分工具自身返回的业务错误与连接传输错误。
type errToolCall struct {
	msg string
}

// Error 返回工具业务错误信息。
func (e errToolCall) Error() string { return e.msg }

// Client 是支持会话复用的 Streamable HTTP MCP 客户端，并发安全。
// 同一个 Client 在多次 ListTools 与 CallTool 之间复用单个底层 ClientSession，仅在传输失效时自动重建连接。
type Client struct {
	cfg     ClientConfig
	hc      *http.Client
	sdk     *mcp.Client
	mu      sync.Mutex
	session *mcp.ClientSession
}

// NewClient 创建远端 MCP 客户端；Endpoint 为空时返回错误。
func NewClient(cfg ClientConfig) (*Client, error) {
	endpoint := strings.TrimSpace(cfg.Endpoint)
	if endpoint == "" {
		return nil, errors.New("mcpx: client endpoint is required")
	}
	cfg.Endpoint = endpoint
	if strings.TrimSpace(cfg.ClientName) == "" {
		cfg.ClientName = "tenon-mcp-client"
	}
	if strings.TrimSpace(cfg.ClientVersion) == "" {
		cfg.ClientVersion = "1.0.0"
	}

	var hc http.Client
	if cfg.HTTPClient != nil {
		hc = *cfg.HTTPClient
	}
	hc.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	if cfg.SignRequest != nil {
		hc.Transport = &signRoundTripper{
			base:   hc.Transport,
			signer: cfg.SignRequest,
		}
	}

	return &Client{
		cfg: cfg,
		hc:  &hc,
		sdk: mcp.NewClient(&mcp.Implementation{Name: cfg.ClientName, Version: cfg.ClientVersion}, nil),
	}, nil
}

// Close 关闭当前复用的底层 MCP 会话。
func (c *Client) Close() error {
	c.mu.Lock()
	cs := c.session
	c.session = nil
	c.mu.Unlock()
	if cs != nil {
		return cs.Close()
	}
	return nil
}

// ListTools 查询远端 MCP 服务端提供的工具列表；若底层会话已断开则自动重建后重试一次。
func (c *Client) ListTools(ctx context.Context) ([]ToolInfo, error) {
	var tools []ToolInfo
	err := c.withSession(ctx, func(cs *mcp.ClientSession) error {
		res, err := cs.ListTools(ctx, &mcp.ListToolsParams{})
		if err != nil {
			return err
		}
		tools = make([]ToolInfo, 0, len(res.Tools))
		for _, t := range res.Tools {
			if t == nil || t.Name == "" {
				continue
			}
			var schemaMap map[string]any
			if t.InputSchema != nil {
				if raw, mErr := json.Marshal(t.InputSchema); mErr == nil {
					_ = json.Unmarshal(raw, &schemaMap)
				}
			}
			var readOnly, destructive bool
			if t.Annotations != nil {
				readOnly = t.Annotations.ReadOnlyHint
				destructive = t.Annotations.DestructiveHint != nil && *t.Annotations.DestructiveHint
			}
			tools = append(tools, ToolInfo{
				Name:            t.Name,
				Title:           t.Title,
				Description:     t.Description,
				InputSchema:     schemaMap,
				ReadOnlyHint:    readOnly,
				DestructiveHint: destructive,
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return tools, nil
}

// CallTool 调用远端 MCP 工具并提取结构化结果；若底层会话失效则自动重建连接重试一次。
func (c *Client) CallTool(ctx context.Context, name string, args map[string]any) (any, error) {
	var out any
	err := c.withSession(ctx, func(cs *mcp.ClientSession) error {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      name,
			Arguments: args,
		})
		if err != nil {
			return err
		}
		parsed, err := ExtractResult(res)
		if err != nil {
			return err
		}
		out = parsed
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// withSession 复用会话执行操作；遇到连接类失败且非调用方上下文取消时重建会话重试一次。
func (c *Client) withSession(ctx context.Context, fn func(cs *mcp.ClientSession) error) error {
	cs, err := c.ensureSession(ctx)
	if err != nil {
		return err
	}
	err = fn(cs)
	if err == nil {
		return nil
	}
	var toolErr errToolCall
	if errors.As(err, &toolErr) || ctx.Err() != nil {
		return err
	}
	c.resetSession(cs)
	cs, connErr := c.ensureSession(ctx)
	if connErr != nil {
		return err
	}
	return fn(cs)
}

// ensureSession 懒连接远端 Streamable HTTP MCP 服务端并缓存会话。
func (c *Client) ensureSession(ctx context.Context) (*mcp.ClientSession, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.session != nil {
		return c.session, nil
	}
	cs, err := c.sdk.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             c.cfg.Endpoint,
		HTTPClient:           c.hc,
		DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		return nil, err
	}
	c.session = cs
	return cs, nil
}

// resetSession 仅当当前缓存会话仍为 old 时关闭并清除，避免误伤并发重建的新会话。
func (c *Client) resetSession(old *mcp.ClientSession) {
	c.mu.Lock()
	shouldClose := c.session == old
	if shouldClose {
		c.session = nil
	}
	c.mu.Unlock()
	if shouldClose && old != nil {
		_ = old.Close()
	}
}

// ExtractResult 从 MCP CallToolResult 提取结果；IsError 为真时返回错误，优先返回 StructuredContent，其次解析 JSON 文本。
func ExtractResult(res *mcp.CallToolResult) (any, error) {
	if res == nil {
		return map[string]any{}, nil
	}
	var texts []string
	for _, item := range res.Content {
		if tc, ok := item.(*mcp.TextContent); ok && tc != nil && tc.Text != "" {
			texts = append(texts, tc.Text)
		}
	}
	joined := strings.TrimSpace(strings.Join(texts, "\n"))
	if res.IsError {
		if joined == "" {
			joined = "mcp tool returned error"
		}
		return nil, errToolCall{msg: joined}
	}
	if res.StructuredContent != nil {
		if raw, err := json.Marshal(res.StructuredContent); err == nil {
			var m map[string]any
			if json.Unmarshal(raw, &m) == nil && m != nil {
				return m, nil
			}
		}
		return res.StructuredContent, nil
	}
	if joined != "" {
		var m map[string]any
		if json.Unmarshal([]byte(joined), &m) == nil && m != nil {
			return m, nil
		}
		return map[string]any{"output": joined}, nil
	}
	return map[string]any{}, nil
}

// signRoundTripper 在发起每次 HTTP 请求前读取请求体并执行 SignRequest 回调。
type signRoundTripper struct {
	base   http.RoundTripper
	signer RequestSigner
}

// RoundTrip 克隆请求并调用签名函数。
func (t *signRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	cloned := req.Clone(req.Context())
	var bodyBytes []byte
	if req.Body != nil {
		var err error
		bodyBytes, err = io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		cloned.Body = io.NopCloser(bytes.NewReader(bodyBytes))
		cloned.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(bodyBytes)), nil
		}
		cloned.ContentLength = int64(len(bodyBytes))
	}
	if err := t.signer(req.Context(), cloned, bodyBytes); err != nil {
		return nil, err
	}
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(cloned)
}

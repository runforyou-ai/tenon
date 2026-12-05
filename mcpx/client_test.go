package mcpx_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/runforyou-ai/tenon/mcpx"
)

type ctxKey string

const userHeaderKey ctxKey = "user_id"

func TestClientSessionReuseAndDynamicSigner(t *testing.T) {
	t.Parallel()

	var initCount atomic.Int32
	var dropOnce atomic.Bool

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var rpc struct {
			JSONRPC string         `json:"jsonrpc"`
			ID      any            `json:"id"`
			Method  string         `json:"method"`
			Params  map[string]any `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&rpc); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch rpc.Method {
		case "initialize":
			initCount.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"protocolVersion": "2025-03-26",
					"capabilities":    map[string]any{"tools": map[string]any{}},
					"serverInfo":      map[string]any{"name": "mock-mcp", "version": "1.0.0"},
				},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"tools": []map[string]any{
						{
							"name":        "echo_user",
							"description": "Echo signed user header",
							"inputSchema": map[string]any{"type": "object"},
							"annotations": map[string]any{"readOnlyHint": true},
						},
					},
				},
			})
		case "tools/call":
			if dropOnce.Swap(false) {
				http.Error(w, "session expired", http.StatusBadGateway)
				return
			}
			name, _ := rpc.Params["name"].(string)
			if name == "fail_tool" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0",
					"id":      rpc.ID,
					"result": map[string]any{
						"isError": true,
						"content": []map[string]any{{"type": "text", "text": "forbidden action"}},
					},
				})
				return
			}
			payload := map[string]any{
				"user_header": r.Header.Get("X-Test-User"),
				"sig_header":  r.Header.Get("X-Test-Sig"),
			}
			raw, _ := json.Marshal(payload)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"result": map[string]any{
					"content":           []map[string]any{{"type": "text", "text": string(raw)}},
					"structuredContent": payload,
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      rpc.ID,
				"error":   map[string]any{"code": -32601, "message": "method not found"},
			})
		}
	}))
	defer ts.Close()

	if _, err := mcpx.NewClient(mcpx.ClientConfig{}); err == nil {
		t.Fatal("expected error when endpoint is empty")
	}

	client, err := mcpx.NewClient(mcpx.ClientConfig{
		Endpoint:   ts.URL,
		HTTPClient: ts.Client(),
		SignRequest: func(ctx context.Context, req *http.Request, body []byte) error {
			uid, _ := ctx.Value(userHeaderKey).(string)
			req.Header.Set("X-Test-User", uid)
			req.Header.Set("X-Test-Sig", "sig-"+uid+"-"+string(rune('0'+len(body)%10)))
			return nil
		},
	})
	if err != nil {
		t.Fatalf("new client: %v", err)
	}
	defer func() { _ = client.Close() }()

	tools, err := client.ListTools(context.Background())
	if err != nil {
		t.Fatalf("list tools: %v", err)
	}
	if len(tools) != 1 || tools[0].Name != "echo_user" || !tools[0].ReadOnlyHint {
		t.Fatalf("unexpected tools: %+v", tools)
	}

	ctxAlice := context.WithValue(context.Background(), userHeaderKey, "alice")
	resA, err := client.CallTool(ctxAlice, "echo_user", map[string]any{"k": "v"})
	if err != nil {
		t.Fatalf("call alice: %v", err)
	}
	mapA, _ := resA.(map[string]any)
	if mapA["user_header"] != "alice" {
		t.Fatalf("alice user_header = %v", mapA["user_header"])
	}

	ctxBob := context.WithValue(context.Background(), userHeaderKey, "bob")
	resB, err := client.CallTool(ctxBob, "echo_user", map[string]any{"k": "v"})
	if err != nil {
		t.Fatalf("call bob: %v", err)
	}
	mapB, _ := resB.(map[string]any)
	if mapB["user_header"] != "bob" {
		t.Fatalf("bob user_header = %v", mapB["user_header"])
	}

	// ListTools + 两次 CallTool 应共用一次 initialize 握手。
	if got := initCount.Load(); got != 1 {
		t.Fatalf("initialize count = %d, want 1", got)
	}

	// 工具本身返回的业务错误不触发重连，直接透传错误文本。
	beforeFailInit := initCount.Load()
	if _, err := client.CallTool(ctxAlice, "fail_tool", nil); err == nil || !errors.Is(err, err) {
		t.Fatalf("expected tool error, got %v", err)
	}
	if initCount.Load() != beforeFailInit {
		t.Fatalf("business tool error should not trigger reconnect")
	}

	// 传输异常时自动关闭并重建会话重连一次，最终成功返回结果。
	dropOnce.Store(true)
	resRetry, err := client.CallTool(ctxAlice, "echo_user", nil)
	if err != nil {
		t.Fatalf("call after drop should reconnect and succeed: %v", err)
	}
	if m, _ := resRetry.(map[string]any); m["user_header"] != "alice" {
		t.Fatalf("unexpected retry result: %v", resRetry)
	}
	if got := initCount.Load(); got != 2 {
		t.Fatalf("initialize count after reconnect = %d, want 2", got)
	}
}

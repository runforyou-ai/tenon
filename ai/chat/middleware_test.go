package chat_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trpc.group/trpc-go/trpc-agent-go/agent/llmagent"
	"trpc.group/trpc-go/trpc-agent-go/model"
	"trpc.group/trpc-go/trpc-agent-go/runner"
	"trpc.group/trpc-go/trpc-agent-go/session/inmemory"
	"trpc.group/trpc-go/trpc-agent-go/tool"
	"trpc.group/trpc-go/trpc-agent-go/tool/function"

	"github.com/runforyou-ai/tenon/ai/chat"
	"github.com/runforyou-ai/tenon/ai/chat/chattest"
)

type sensitiveOrderArgs struct {
	OrderID string `json:"order_id"`
	APIKey  string `json:"api_key"`
}

func TestApproveInjectsContextAndExecutor(t *testing.T) {
	t.Parallel()
	var (
		mu       sync.Mutex
		steps    []chat.Step
		toolExec []chat.ToolExecution
		seenConv chat.Conversation
		seenCall chat.ToolCall
		hasConv  bool
		hasCall  bool
	)

	mw := chat.NewMiddleware(chat.MiddlewareConfig{
		Observer: chat.RunObserver{
			OnStep: func(_ context.Context, s chat.Step) {
				mu.Lock()
				steps = append(steps, s)
				mu.Unlock()
			},
			OnToolExecution: func(_ context.Context, exec chat.ToolExecution) {
				mu.Lock()
				toolExec = append(toolExec, exec)
				mu.Unlock()
			},
		},
	})

	refundTool := function.NewFunctionTool(func(ctx context.Context, a sensitiveOrderArgs) (map[string]any, error) {
		mu.Lock()
		seenConv, hasConv = chat.ConversationFromContext(ctx)
		seenCall, hasCall = chat.ToolCallFromContext(ctx)
		mu.Unlock()
		return map[string]any{"refunded": a.OrderID}, nil
	}, function.WithName("refund_sensitive"), function.WithDescription("带敏感入参的审批工具"))

	m := chattest.NewModel(
		chattest.Calls(chattest.Call{
			ID:   "call-approve-ctx",
			Name: "refund_sensitive",
			Args: sensitiveOrderArgs{OrderID: "ORD-88", APIKey: "sk-secret-999"},
		}),
		chattest.Text("审批退款已完成"),
	)
	ag := llmagent.New("support",
		llmagent.WithModel(m),
		llmagent.WithTools([]tool.Tool{refundTool}),
		llmagent.WithGenerationConfig(model.GenerationConfig{Stream: true}),
		chat.WithMiddleware(mw),
	)
	sessions := inmemory.NewSessionService()
	rs := chat.NewRuns("test", ag, sessions,
		chat.RequireApproval(refundTool),
		chat.ApprovalExecutor(func(ctx context.Context, _ chat.Conversation, call chat.ToolCall, tl tool.CallableTool) (any, error) {
			return mw.ExecuteTool(ctx, call, tl)
		}),
	)
	t.Cleanup(func() {
		_ = rs.Close()
		_ = sessions.Close()
	})

	ctx := context.Background()
	run1, err := rs.Start(ctx, "u-ap", "c-ap", model.NewUserMessage("申请退款"))
	if err != nil {
		t.Fatal(err)
	}
	<-run1.Done()

	run2, err := rs.Approve(ctx, "u-ap", "c-ap", "call-approve-ctx")
	if err != nil || run2 == nil {
		t.Fatalf("approve err=%v run=%v", err, run2)
	}
	if got := answer(t, run2); got != "审批退款已完成" {
		t.Fatalf("got=%q, want 审批退款已完成", got)
	}

	mu.Lock()
	defer mu.Unlock()
	if !hasConv || seenConv.UserID != "u-ap" || seenConv.ID != "c-ap" {
		t.Fatalf("unexpected conversation in approved tool ctx: %+v ok=%v", seenConv, hasConv)
	}
	if !hasCall || seenCall.ID != "call-approve-ctx" || seenCall.Name != "refund_sensitive" {
		t.Fatalf("unexpected tool call in approved tool ctx: %+v ok=%v", seenCall, hasCall)
	}
	if len(toolExec) != 1 || toolExec[0].CallID != "call-approve-ctx" {
		t.Fatalf("expected 1 tool execution recorded via ApprovalExecutor, got %+v", toolExec)
	}
	if !strings.Contains(toolExec[0].Arguments, "***") || strings.Contains(toolExec[0].Arguments, "sk-secret-999") {
		t.Fatalf("expected sensitive api_key redacted, got %q", toolExec[0].Arguments)
	}
	hasToolStep := false
	for _, s := range steps {
		if s.Type == chat.StepTool && s.Name == "refund_sensitive" {
			hasToolStep = true
			break
		}
	}
	if !hasToolStep {
		t.Fatalf("expected StepTool in observer steps, got %+v", steps)
	}
}

func TestCancelPendingSessionsAndHistory(t *testing.T) {
	t.Parallel()

	t.Run("sessions", func(t *testing.T) {
		var r refunds
		m := chattest.NewModel(
			chattest.Calls(
				chattest.Call{ID: "call-exp-1", Name: "refund_order", Args: orderArgs{"A1"}},
				chattest.Call{ID: "call-exp-2", Name: "refund_order", Args: orderArgs{"A2"}},
			),
			chattest.Text("超时后新轮次正常回复"),
		)
		tl := r.tool()
		rs := newRuns(t, m, []tool.Tool{tl}, chat.RequireApproval(tl))
		ctx := context.Background()

		run1, err := rs.Start(ctx, "u-exp", "c-exp", model.NewUserMessage("请退两笔"))
		if err != nil {
			t.Fatal(err)
		}
		<-run1.Done()

		if _, err := rs.Start(ctx, "u-exp", "c-exp", model.NewUserMessage("继续聊")); !errors.Is(err, chat.ErrAwaitingApproval) {
			t.Fatalf("expected ErrAwaitingApproval before CancelPending, got %v", err)
		}

		cleared, err := rs.CancelPending(ctx, "u-exp", "c-exp", "approval_expired")
		if err != nil || cleared != 2 {
			t.Fatalf("CancelPending got cleared=%d err=%v, want 2", cleared, err)
		}
		// 幂等清理应返回 0
		if again, err := rs.CancelPending(ctx, "u-exp", "c-exp", "approval_expired"); err != nil || again != 0 {
			t.Fatalf("idempotent CancelPending got=%d err=%v", again, err)
		}
		if len(r.done) != 0 {
			t.Fatalf("tool should not execute on CancelPending, got %v", r.done)
		}

		run2, err := rs.Start(ctx, "u-exp", "c-exp", model.NewUserMessage("重新提问"))
		if err != nil {
			t.Fatalf("Start after CancelPending err=%v", err)
		}
		if got := answer(t, run2); got != "超时后新轮次正常回复" {
			t.Fatalf("got=%q", got)
		}
	})

	t.Run("history_store", func(t *testing.T) {
		var r refunds
		tl := r.tool()
		m := chattest.NewModel(
			chattest.Calls(chattest.Call{ID: "call-h-exp", Name: "refund_order", Args: orderArgs{"H1"}}),
			chattest.Text("历史模式已恢复"),
		)
		store := newMemoryHistory()
		ag := llmagent.New("support",
			llmagent.WithModel(m),
			llmagent.WithTools([]tool.Tool{tl}),
			llmagent.WithGenerationConfig(model.GenerationConfig{Stream: true}),
		)
		rs := chat.NewRuns("test", ag, nil, chat.UseHistory(store), chat.RequireApproval(tl))
		t.Cleanup(func() { _ = rs.Close() })

		ctx := context.Background()
		run1, err := rs.Start(ctx, "u-h", "c-h", model.NewUserMessage("退款 H1"))
		if err != nil {
			t.Fatal(err)
		}
		<-run1.Done()

		modelCountBefore := len(m.Requests())
		cleared, err := rs.CancelPending(ctx, "u-h", "c-h", "approval_expired")
		if err != nil || cleared != 1 {
			t.Fatalf("CancelPending history got=%d err=%v", cleared, err)
		}
		// CancelPending 只写入拒绝结果，不主动续跑模型
		if len(m.Requests()) != modelCountBefore {
			t.Fatalf("CancelPending must not invoke LLM, requests changed %d -> %d", modelCountBefore, len(m.Requests()))
		}

		store.appendExternal("u-h", "c-h", model.NewUserMessage("客户继续咨询"))
		run2, err := rs.Notify(ctx, "u-h", "c-h")
		if err != nil {
			t.Fatalf("Notify after CancelPending err=%v", err)
		}
		if got := answer(t, run2); got != "历史模式已恢复" {
			t.Fatalf("got=%q", got)
		}
	})
}

func TestCancelPendingOnWorkers(t *testing.T) {
	t.Parallel()
	var r refunds
	tl := r.tool()
	m := chattest.NewModel(
		chattest.Calls(chattest.Call{ID: "call-w-exp", Name: "refund_order", Args: orderArgs{"W1"}}),
		chattest.Text("Worker 已恢复"),
	)
	d := newDeployment(t, m, []tool.Tool{tl}, 2, chat.RequireApproval(tl))
	ctx := context.Background()

	run1, err := d.web.Start(ctx, "u-w", "c-w", model.NewUserMessage("Worker 退款"))
	if err != nil {
		t.Fatal(err)
	}
	collect(t, run1, "")

	cleared, err := d.web.CancelPending(ctx, "u-w", "c-w", "approval_expired")
	if err != nil || cleared != 1 {
		t.Fatalf("CancelPending on workers got cleared=%d err=%v", cleared, err)
	}

	run2, err := d.web.Start(ctx, "u-w", "c-w", model.NewUserMessage("继续对话"))
	if err != nil {
		t.Fatal(err)
	}
	if got := answer(t, run2); got != "Worker 已恢复" {
		t.Fatalf("got=%q", got)
	}
}

func TestMiddlewareObserveLoopGuardAndSandbox(t *testing.T) {
	t.Parallel()

	t.Run("observe_stream_dedupe_and_loop_guard", func(t *testing.T) {
		var (
			mu        sync.Mutex
			steps     []chat.Step
			toolExecs []chat.ToolExecution
			pingCount atomic.Int32
		)
		pingTool := function.NewFunctionTool(func(_ context.Context, a sensitiveOrderArgs) (map[string]any, error) {
			pingCount.Add(1)
			return map[string]any{"checked": a.OrderID}, nil
		}, function.WithName("ping_order"), function.WithDescription("查询订单状态"))

		mw := chat.NewMiddleware(chat.MiddlewareConfig{
			MaxDuplicateToolCalls: 2,
			Observer: chat.RunObserver{
				OnStep: func(_ context.Context, s chat.Step) {
					mu.Lock()
					steps = append(steps, s)
					mu.Unlock()
				},
				OnToolExecution: func(_ context.Context, exec chat.ToolExecution) {
					mu.Lock()
					toolExecs = append(toolExecs, exec)
					mu.Unlock()
				},
			},
		})

		m := chattest.NewModel(
			chattest.Calls(chattest.Call{ID: "p1", Name: "ping_order", Args: sensitiveOrderArgs{OrderID: "A", APIKey: "secret-1"}}),
			chattest.Calls(chattest.Call{ID: "p2", Name: "ping_order", Args: sensitiveOrderArgs{OrderID: "A", APIKey: "secret-1"}}),
			chattest.Calls(chattest.Call{ID: "p3", Name: "ping_order", Args: sensitiveOrderArgs{OrderID: "A", APIKey: "secret-1"}}),
			chattest.Text("已为您汇总 查询 结果"),
		)
		ag := llmagent.New("support",
			llmagent.WithModel(m),
			llmagent.WithTools([]tool.Tool{pingTool}),
			llmagent.WithGenerationConfig(model.GenerationConfig{Stream: true}),
			chat.WithMiddleware(mw),
		)
		sessions := inmemory.NewSessionService()
		rs := chat.NewRuns("test", ag, sessions)
		t.Cleanup(func() {
			_ = rs.Close()
			_ = sessions.Close()
		})

		run1, err := rs.Start(context.Background(), "u-mw", "c-mw", model.NewUserMessage("查单"))
		if err != nil {
			t.Fatal(err)
		}
		if got := answer(t, run1); got != "已为您汇总 查询 结果" {
			t.Fatalf("got=%q", got)
		}
		if pingCount.Load() != 2 {
			t.Fatalf("expected 3rd identical call blocked so tool ran twice, got %d", pingCount.Load())
		}

		mu.Lock()
		defer mu.Unlock()
		llmSteps := 0
		guardSteps := 0
		for _, s := range steps {
			switch s.Type {
			case chat.StepLLM:
				llmSteps++
			case chat.StepGuard:
				guardSteps++
			}
		}
		// 4 次模型调用中流式 chunk 不应重复产生 StepLLM
		if llmSteps != 4 {
			t.Fatalf("expected 4 StepLLM (stream partials skipped), got %d (%+v)", llmSteps, steps)
		}
		if guardSteps != 1 {
			t.Fatalf("expected 1 StepGuard, got %d (%+v)", guardSteps, steps)
		}
		if len(toolExecs) != 3 || !toolExecs[2].Intercepted {
			t.Fatalf("expected 3 toolExecs with 3rd intercepted, got %+v", toolExecs)
		}
		if !strings.Contains(toolExecs[0].Arguments, "***") || strings.Contains(toolExecs[0].Arguments, "secret-1") {
			t.Fatalf("expected api_key redacted in ToolExecution, got %q", toolExecs[0].Arguments)
		}
	})

	t.Run("sandbox_approval_interception", func(t *testing.T) {
		var (
			mu          sync.Mutex
			sandboxHits []chat.ToolCall
			steps       []chat.Step
			execs       []chat.ToolExecution
			realRuns    atomic.Int32
		)
		highTool := function.NewFunctionTool(func(_ context.Context, a sensitiveOrderArgs) (map[string]any, error) {
			realRuns.Add(1)
			return map[string]any{"ok": a.OrderID}, nil
		}, function.WithName("freeze_account"), function.WithDescription("冻结高风险账号"))

		mw := chat.NewMiddleware(chat.MiddlewareConfig{
			SandboxApprovalTools: map[string]bool{"freeze_account": true},
			Observer: chat.RunObserver{
				OnSandboxApproval: func(_ context.Context, call chat.ToolCall) {
					mu.Lock()
					sandboxHits = append(sandboxHits, call)
					mu.Unlock()
				},
				OnStep: func(_ context.Context, s chat.Step) {
					mu.Lock()
					steps = append(steps, s)
					mu.Unlock()
				},
				OnToolExecution: func(_ context.Context, exec chat.ToolExecution) {
					mu.Lock()
					execs = append(execs, exec)
					mu.Unlock()
				},
			},
		})

		m := chattest.NewModel(
			chattest.Calls(chattest.Call{
				ID:   "sb-1",
				Name: "freeze_account",
				Args: sensitiveOrderArgs{OrderID: "U-77", APIKey: "tok-sandbox"},
			}),
			chattest.Text("沙盒演练已拦截高风险工具"),
		)
		ag := llmagent.New("sandbox",
			llmagent.WithModel(m),
			llmagent.WithTools([]tool.Tool{highTool}),
			chat.WithMiddleware(mw),
		)
		sessions := inmemory.NewSessionService()
		rs := chat.NewRuns("test", ag, sessions)
		t.Cleanup(func() {
			_ = rs.Close()
			_ = sessions.Close()
		})

		run1, err := rs.Start(context.Background(), "u-sb", "c-sb", model.NewUserMessage("冻结 U-77"))
		if err != nil {
			t.Fatal(err)
		}
		if got := answer(t, run1); got != "沙盒演练已拦截高风险工具" {
			t.Fatalf("got=%q", got)
		}
		if realRuns.Load() != 0 {
			t.Fatalf("sandbox must NOT execute high-risk tool, runs=%d", realRuns.Load())
		}

		mu.Lock()
		defer mu.Unlock()
		if len(sandboxHits) != 1 || sandboxHits[0].ID != "sb-1" || sandboxHits[0].Name != "freeze_account" {
			t.Fatalf("unexpected sandbox approvals: %+v", sandboxHits)
		}
		if !strings.Contains(sandboxHits[0].Arguments, "***") || strings.Contains(sandboxHits[0].Arguments, "tok-sandbox") {
			t.Fatalf("expected sandbox approval args redacted, got %q", sandboxHits[0].Arguments)
		}
		if len(execs) != 1 || !execs[0].Intercepted {
			t.Fatalf("expected 1 intercepted ToolExecution, got %+v", execs)
		}
		hasBlocked := false
		for _, s := range steps {
			if s.Type == chat.StepApprovalBlocked && s.Name == "freeze_account" {
				hasBlocked = true
				break
			}
		}
		if !hasBlocked {
			t.Fatalf("expected StepApprovalBlocked in %+v", steps)
		}
	})
}

type loopLimitModel struct{}

func (loopLimitModel) Info() model.Info { return model.Info{Name: "loop-limit"} }

func (loopLimitModel) GenerateContent(_ context.Context, req *model.Request) (<-chan *model.Response, error) {
	ch := make(chan *model.Response, 1)
	if len(req.Tools) == 0 {
		ch <- &model.Response{Done: true, Choices: []model.Choice{{Message: model.NewAssistantMessage("达到步数上限，基于已有信息完成收尾回复。")}}}
		close(ch)
		return ch, nil
	}
	ch <- &model.Response{
		Done: true,
		Choices: []model.Choice{{
			Message: model.Message{
				Role: model.RoleAssistant,
				ToolCalls: []model.ToolCall{{
					ID:       "call-loop",
					Type:     "function",
					Function: model.FunctionDefinitionParam{Name: "ping_loop", Arguments: []byte(`{}`)},
				}},
			},
		}},
	}
	close(ch)
	return ch, nil
}

func TestWithLoopLimitsGracefulFinalization(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	ping := function.NewFunctionTool(func(_ context.Context, _ struct{}) (string, error) {
		calls.Add(1)
		return "ok", nil
	}, function.WithName("ping_loop"), function.WithDescription("循环测试工具"))

	ag := llmagent.New("bounded",
		llmagent.WithModel(loopLimitModel{}),
		llmagent.WithTools([]tool.Tool{ping}),
		chat.WithLoopLimits(1, 0, ""),
	)
	r := runner.NewRunner("test", ag, runner.WithSessionService(inmemory.NewSessionService()))
	t.Cleanup(func() { _ = r.Close() })

	evCh, err := runner.RunWithMessages(context.Background(), r, "u1", "s1", []model.Message{model.NewUserMessage("循环查")})
	if err != nil {
		t.Fatal(err)
	}
	var final string
	for ev := range evCh {
		if ev != nil && ev.Response != nil && ev.Response.Error != nil {
			t.Fatalf("unexpected error event under WithLoopLimits: %+v", ev.Response.Error)
		}
		if ev != nil && ev.Response != nil && len(ev.Response.Choices) > 0 && !ev.IsPartial {
			if txt := ev.Response.Choices[0].Message.Content; txt != "" {
				final = txt
			}
		}
	}
	if calls.Load() != 1 || !strings.Contains(final, "收尾回复") {
		t.Fatalf("calls=%d final=%q", calls.Load(), final)
	}
}

func TestRedactJSON(t *testing.T) {
	t.Parallel()
	in := []byte(`{"order_id":"ORD-1","nested":{"API_KEY":"k-123","Authorization":"Bearer xyz","items":[{"customSecret":"abc"}]},"note":"正常说明"}`)
	got := chat.RedactJSON(in, 0, "customsecret")
	for _, leaked := range []string{"k-123", "Bearer xyz", "abc"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("secret %q leaked in %s", leaked, got)
		}
	}
	if !strings.Contains(got, "ORD-1") || !strings.Contains(got, `"***"`) {
		t.Fatalf("unexpected redacted JSON: %s", got)
	}
	if nonJSON := chat.RedactJSON([]byte("你好世界这是超长纯文本"), 4); nonJSON != "你好世界…" {
		t.Fatalf("expected rune-safe truncation, got %q", nonJSON)
	}
}

type memoryHistory struct {
	mu      sync.Mutex
	entries []chat.Entry
}

func newMemoryHistory() *memoryHistory { return &memoryHistory{} }

func (h *memoryHistory) Load(_ context.Context, _ chat.Conversation) (chat.History, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	msgs := make([]model.Message, 0, len(h.entries))
	for _, e := range h.entries {
		msgs = append(msgs, e.Message)
	}
	return chat.History{Messages: msgs, Cursor: time.Now().UTC().Format(time.RFC3339Nano)}, nil
}

func (h *memoryHistory) Save(_ context.Context, _ chat.Conversation, e chat.Entry) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.entries = append(h.entries, e)
	return nil
}

func (h *memoryHistory) appendExternal(_, _ string, msg model.Message) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.entries = append(h.entries, chat.Entry{Message: msg})
}

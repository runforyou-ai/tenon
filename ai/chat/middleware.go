package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/cockroachdb/errors"
	trpcagent "trpc.group/trpc-go/trpc-agent-go/agent"
	"trpc.group/trpc-go/trpc-agent-go/agent/llmagent"
	"trpc.group/trpc-go/trpc-agent-go/model"
	"trpc.group/trpc-go/trpc-agent-go/tool"
)

// DefaultFinalizationInstruction 是工具调用次数或模型轮次达到上限时的默认收敛提示。
const DefaultFinalizationInstruction = "You have reached the maximum number of steps for this turn. " +
	"Do not invoke any further tools or emit tool calls. " +
	"Provide a concise, helpful response using only the verified facts and tool outputs gathered so far."

// defaultSensitiveKeys 是 RedactJSON 默认脱敏的敏感键名特征（大小写不敏感子串匹配）。
var defaultSensitiveKeys = []string{
	"token",
	"secret",
	"password",
	"passwd",
	"api_key",
	"apikey",
	"authorization",
	"cookie",
	"credential",
	"private_key",
	"access_key",
}

// StepType 表示 ReAct 循环中的步骤类型。
type StepType string

const (
	// StepLLM 表示一次完整的模型推理请求与响应步骤。
	StepLLM StepType = "llm"
	// StepTool 表示一次实际执行完成（或出错）的工具调用步骤。
	StepTool StepType = "tool"
	// StepGuard 表示触发重复调用防护等护栏拦截的步骤。
	StepGuard StepType = "guard"
	// StepApprovalBlocked 表示在沙盒演练模式下拦截高风险待审批工具的步骤。
	StepApprovalBlocked StepType = "approval_blocked"
)

// Step 描述单次 ReAct 循环步骤的观测记录。
type Step struct {
	Type       StepType      `json:"step_type"`             // 步骤类型：llm、tool、guard 或 approval_blocked
	Name       string        `json:"name"`                  // 步骤名称，例如 step_1 或工具名
	Summary    string        `json:"summary,omitempty"`     // 精简后的结果摘要
	Duration   time.Duration `json:"-"`                     // 步骤耗时
	DurationMS int64         `json:"duration_ms,omitempty"` // 步骤耗时（毫秒）
	Error      string        `json:"error,omitempty"`       // 失败原因（若有）
}

// ToolExecution 描述单次工具调用（含真实执行或中间件拦截）的审计记录。
type ToolExecution struct {
	CallID        string        `json:"call_id"`                  // 模型生成的工具调用唯一 ID
	Name          string        `json:"name"`                     // 工具名称
	Arguments     string        `json:"arguments,omitempty"`      // 脱敏并截断后的 JSON 参数
	Duration      time.Duration `json:"-"`                        // 执行耗时
	DurationMS    int64         `json:"duration_ms"`              // 执行耗时（毫秒）
	ResultSummary string        `json:"result_summary,omitempty"` // 截断后的返回摘要
	Error         string        `json:"error,omitempty"`          // 执行报错信息（若有）
	Intercepted   bool          `json:"intercepted,omitempty"`    // 是否在 BeforeTool 阶段被中间件直接拦截
}

// RunObserver 接收 ReAct 循环运行期间产生的轨迹与告警事件，各回调字段均可选。
type RunObserver struct {
	OnStep            func(ctx context.Context, step Step)           // 每完成或拦截一个步骤时回调
	OnToolExecution   func(ctx context.Context, exec ToolExecution)  // 每次工具调用结束或被拦截时回调
	OnSandboxApproval func(ctx context.Context, call ToolCall)       // 沙盒拦截需人工确认的工具时回调（Arguments 已脱敏）
	OnModelError      func(ctx context.Context, step int, err error) // 模型请求返回错误或响应含 Error 时回调
	OnAgentError      func(ctx context.Context, err error)           // Agent 整体运行结束且返回错误时回调
}

// MiddlewareConfig 配置 NewMiddleware 构造的统一 ReAct 运行中间件。
type MiddlewareConfig struct {
	MaxDuplicateToolCalls int                                                                           // 同一运行内同工具同参数允许调用上限；小于等于 0 时不限制
	SandboxApprovalTools  map[string]bool                                                               // 沙盒模式下拦截真实执行并转为模拟审批的工具名集合
	MaxArgRunes           int                                                                           // 工具入参摘要保留的最大字符数，小于等于 0 时默认 400
	MaxResultRunes        int                                                                           // 工具出参摘要保留的最大字符数，小于等于 0 时默认 240
	SensitiveKeys         []string                                                                      // 在默认敏感键基础上额外需要脱敏的键名子串
	BeforeModel           func(ctx context.Context, req *model.Request) (context.Context, error)        // 请求模型前注入上下文或校验的可选钩子
	BeforeTool            func(ctx context.Context, args *tool.BeforeToolArgs) (context.Context, error) // 工具执行前注入上下文的可选钩子
	Observer              RunObserver                                                                   // 运行轨迹与异常事件观察器
}

// Middleware 为 trpc-agent-go 的 llmagent 提供统一的生命周期回调、循环护栏、沙盒拦截与脱敏审计。
type Middleware struct {
	cfg          MiddlewareConfig
	sandboxTools map[string]bool
	maxArgRunes  int
	maxResRunes  int

	mu              sync.Mutex
	llmStep         int
	modelStarted    time.Time
	toolStarted     map[string]time.Time
	duplicateCounts map[string]int
}

// NewMiddleware 按 cfg 创建可绑定到单个 llmagent 实例（或单次运行）的 Middleware。
func NewMiddleware(cfg MiddlewareConfig) *Middleware {
	var sandbox map[string]bool
	if len(cfg.SandboxApprovalTools) > 0 {
		sandbox = make(map[string]bool, len(cfg.SandboxApprovalTools))
		for k, v := range cfg.SandboxApprovalTools {
			if v && k != "" {
				sandbox[k] = true
			}
		}
	}
	return &Middleware{
		cfg:             cfg,
		sandboxTools:    sandbox,
		maxArgRunes:     cmp.Or(cfg.MaxArgRunes, 400),
		maxResRunes:     cmp.Or(cfg.MaxResultRunes, 240),
		toolStarted:     make(map[string]time.Time),
		duplicateCounts: make(map[string]int),
	}
}

// WithLoopLimits 为 llmagent 设置工具步数、模型调用次数上限，以及触达上限后的无工具优雅收尾提示词。
// maxToolIterations 或 maxLLMCalls 小于等于 0 时对应上限不设置；若仅设置 maxToolIterations，默认将 maxLLMCalls 设为 max(maxToolIterations+2, 3)。
func WithLoopLimits(maxToolIterations, maxLLMCalls int, finalizationInstruction string) llmagent.Option {
	instr := cmp.Or(strings.TrimSpace(finalizationInstruction), DefaultFinalizationInstruction)
	var opts []llmagent.Option
	if maxToolIterations > 0 {
		opts = append(opts,
			llmagent.WithMaxToolIterations(maxToolIterations),
			llmagent.WithToolIterationLimitFinalization(instr),
		)
	}
	llmLimit := maxLLMCalls
	if llmLimit <= 0 && maxToolIterations > 0 {
		llmLimit = max(maxToolIterations+2, 3)
	}
	if llmLimit > 0 {
		opts = append(opts,
			llmagent.WithMaxLLMCalls(llmLimit),
			llmagent.WithLLMCallLimitFinalization(instr),
		)
	}
	return func(o *llmagent.Options) {
		for _, opt := range opts {
			opt(o)
		}
	}
}

// WithMiddleware 一次性为 llmagent 挂载 Middleware 的 Agent、Model 与 Tool 三级回调；m 为 nil 时不生效。
func WithMiddleware(m *Middleware) llmagent.Option {
	if m == nil {
		return func(*llmagent.Options) {}
	}
	opts := m.Options()
	return func(o *llmagent.Options) {
		for _, opt := range opts {
			opt(o)
		}
	}
}

// Options 返回将 m 挂载到 llmagent 所需的回调选项切片。
func (m *Middleware) Options() []llmagent.Option {
	return []llmagent.Option{
		llmagent.WithAgentCallbacks(m.AgentCallbacks()),
		llmagent.WithModelCallbacks(m.ModelCallbacks()),
		llmagent.WithToolCallbacks(m.ToolCallbacks()),
	}
}

// AgentCallbacks 返回 Agent 级回调，用于捕获整体运行的错误结束事件。
func (m *Middleware) AgentCallbacks() *trpcagent.Callbacks {
	return &trpcagent.Callbacks{
		AfterAgent: []trpcagent.AfterAgentCallbackStructured{
			func(ctx context.Context, args *trpcagent.AfterAgentArgs) (*trpcagent.AfterAgentResult, error) {
				if args != nil && args.Error != nil && m.cfg.Observer.OnAgentError != nil {
					m.cfg.Observer.OnAgentError(ctx, args.Error)
				}
				return nil, nil
			},
		},
	}
}

// ModelCallbacks 返回模型级回调，负责步骤计数计时、跳过流式中间分片、记录 StepLLM 以及转发模型异常。
func (m *Middleware) ModelCallbacks() *model.Callbacks {
	return &model.Callbacks{
		BeforeModel: []model.BeforeModelCallbackStructured{
			func(ctx context.Context, args *model.BeforeModelArgs) (*model.BeforeModelResult, error) {
				m.mu.Lock()
				m.llmStep++
				m.modelStarted = time.Now()
				m.mu.Unlock()
				if m.cfg.BeforeModel == nil {
					return nil, nil
				}
				var req *model.Request
				if args != nil {
					req = args.Request
				}
				nextCtx, err := m.cfg.BeforeModel(ctx, req)
				if err != nil {
					return nil, err
				}
				if nextCtx == nil || nextCtx == ctx {
					return nil, nil
				}
				return &model.BeforeModelResult{Context: nextCtx}, nil
			},
		},
		AfterModel: []model.AfterModelCallbackStructured{
			func(ctx context.Context, args *model.AfterModelArgs) (*model.AfterModelResult, error) {
				if args == nil {
					return nil, nil
				}
				// 流式响应的增量 chunk 不单独记步骤，仅在完整响应或出错时记录一条 StepLLM。
				if args.Error == nil && args.Response != nil && args.Response.IsPartial {
					return nil, nil
				}
				m.mu.Lock()
				stepNum := max(m.llmStep, 1)
				started := m.modelStarted
				m.mu.Unlock()

				var dur time.Duration
				if !started.IsZero() {
					dur = time.Since(started)
				}
				step := Step{
					Type:       StepLLM,
					Name:       fmt.Sprintf("step_%d", stepNum),
					Duration:   dur,
					DurationMS: dur.Milliseconds(),
				}
				if args.Error != nil {
					step.Error = args.Error.Error()
					m.emitStep(ctx, step)
					if m.cfg.Observer.OnModelError != nil {
						m.cfg.Observer.OnModelError(ctx, stepNum, args.Error)
					}
					return nil, nil
				}
				if args.Response != nil && args.Response.Error != nil {
					step.Error = args.Response.Error.Message
					m.emitStep(ctx, step)
					if m.cfg.Observer.OnModelError != nil {
						m.cfg.Observer.OnModelError(ctx, stepNum, errors.New(args.Response.Error.Message))
					}
					return nil, nil
				}
				step.Summary = summarizeModelResponse(args.Response)
				m.emitStep(ctx, step)
				return nil, nil
			},
		},
	}
}

// ToolCallbacks 返回工具级回调，依次执行自定义 BeforeTool、沙盒高风险拦截、重复调用防护及 AfterTool 审计记录。
func (m *Middleware) ToolCallbacks() *tool.Callbacks {
	return &tool.Callbacks{
		BeforeTool: []tool.BeforeToolCallbackStructured{
			func(ctx context.Context, args *tool.BeforeToolArgs) (*tool.BeforeToolResult, error) {
				nextCtx := ctx
				if m.cfg.BeforeTool != nil {
					updated, err := m.cfg.BeforeTool(nextCtx, args)
					if err != nil {
						return nil, err
					}
					if updated != nil {
						nextCtx = updated
					}
				}
				if args == nil {
					if nextCtx == ctx {
						return nil, nil
					}
					return &tool.BeforeToolResult{Context: nextCtx}, nil
				}

				if args.ToolCallID != "" {
					m.mu.Lock()
					m.toolStarted[args.ToolCallID] = time.Now()
					m.mu.Unlock()
				}

				sanitizedArgs := RedactJSON(args.Arguments, m.maxArgRunes, m.cfg.SensitiveKeys...)
				callID := cmp.Or(strings.TrimSpace(args.ToolCallID), args.ToolName+":"+time.Now().UTC().Format("150405.000"))

				// 沙盒演练模式下阻断真实执行，转为模拟待审批条目反馈给模型。
				if m.sandboxTools[args.ToolName] {
					dur := m.popToolDuration(args.ToolCallID)
					if m.cfg.Observer.OnSandboxApproval != nil {
						m.cfg.Observer.OnSandboxApproval(nextCtx, ToolCall{
							ID:        callID,
							Name:      args.ToolName,
							Arguments: sanitizedArgs,
						})
					}
					summary := "Simulated approval gate in sandbox"
					m.emitStep(nextCtx, Step{
						Type:       StepApprovalBlocked,
						Name:       args.ToolName,
						Summary:    summary,
						Duration:   dur,
						DurationMS: dur.Milliseconds(),
					})
					m.emitToolExec(nextCtx, ToolExecution{
						CallID:        callID,
						Name:          args.ToolName,
						Arguments:     sanitizedArgs,
						Duration:      dur,
						DurationMS:    dur.Milliseconds(),
						ResultSummary: summary,
						Intercepted:   true,
					})
					return &tool.BeforeToolResult{
						Context: nextCtx,
						CustomResult: map[string]any{
							"approval_required": true,
							"simulated":         true,
							"tool":              args.ToolName,
							"message":           "High-impact tool execution was intercepted in sandbox mode (requires human approval in production).",
						},
					}, nil
				}

				// 重复同参调用死循环防护：超过上限时返回提示性结果引导模型收敛。
				if m.cfg.MaxDuplicateToolCalls > 0 {
					sig := args.ToolName + ":" + canonicalJSON(args.Arguments)
					m.mu.Lock()
					m.duplicateCounts[sig]++
					count := m.duplicateCounts[sig]
					m.mu.Unlock()
					if count > m.cfg.MaxDuplicateToolCalls {
						dur := m.popToolDuration(args.ToolCallID)
						summary := fmt.Sprintf("Blocked duplicate tool call with identical arguments (#%d)", count)
						m.emitStep(nextCtx, Step{
							Type:       StepGuard,
							Name:       args.ToolName,
							Summary:    summary,
							Duration:   dur,
							DurationMS: dur.Milliseconds(),
						})
						m.emitToolExec(nextCtx, ToolExecution{
							CallID:        callID,
							Name:          args.ToolName,
							Arguments:     sanitizedArgs,
							Duration:      dur,
							DurationMS:    dur.Milliseconds(),
							ResultSummary: summary,
							Intercepted:   true,
						})
						return &tool.BeforeToolResult{
							Context: nextCtx,
							CustomResult: map[string]any{
								"error":   "duplicate_tool_call_blocked",
								"message": "Duplicate tool call with identical arguments blocked. Use previous tool outputs to reply or hand over to a human agent.",
							},
						}, nil
					}
				}

				if nextCtx == ctx {
					return nil, nil
				}
				return &tool.BeforeToolResult{Context: nextCtx}, nil
			},
		},
		AfterTool: []tool.AfterToolCallbackStructured{
			func(ctx context.Context, args *tool.AfterToolArgs) (*tool.AfterToolResult, error) {
				if args == nil {
					return nil, nil
				}
				dur := m.popToolDuration(args.ToolCallID)
				callID := cmp.Or(strings.TrimSpace(args.ToolCallID), args.ToolName+":"+time.Now().UTC().Format("150405.000"))
				exec := ToolExecution{
					CallID:     callID,
					Name:       args.ToolName,
					Arguments:  RedactJSON(args.Arguments, m.maxArgRunes, m.cfg.SensitiveKeys...),
					Duration:   dur,
					DurationMS: dur.Milliseconds(),
				}
				if args.Error != nil {
					exec.Error = args.Error.Error()
				} else if args.Result != nil {
					raw, _ := json.Marshal(args.Result)
					exec.ResultSummary = truncateRunes(string(raw), m.maxResRunes)
				}
				m.emitToolExec(ctx, exec)
				m.emitStep(ctx, Step{
					Type:       StepTool,
					Name:       args.ToolName,
					Summary:    exec.ResultSummary,
					Duration:   dur,
					DurationMS: dur.Milliseconds(),
					Error:      exec.Error,
				})
				return nil, nil
			},
		},
	}
}

// ExecuteTool 经由 m 的 ToolCallbacks 链执行单次工具调用，便于 ApprovalExecutor 与主循环共用一套中间逻辑。
func (m *Middleware) ExecuteTool(ctx context.Context, call ToolCall, t tool.CallableTool) (any, error) {
	if m == nil {
		return ExecuteTool(ctx, call, t, nil)
	}
	return ExecuteTool(ctx, call, t, m.ToolCallbacks())
}

// ExecuteTool 按 trpc-agent-go 的回调语义依次执行 BeforeTool、t.Call 与 AfterTool，
// 供 Runs.Approve 的 ApprovalExecutor 在恢复执行时复用工具中间件。
func ExecuteTool(ctx context.Context, call ToolCall, t tool.CallableTool, cbs *tool.Callbacks) (any, error) {
	if t == nil {
		return nil, errors.New("chat: nil tool")
	}
	decl := t.Declaration()
	argBytes := []byte(call.Arguments)
	if cbs != nil {
		bRes, err := cbs.RunBeforeTool(ctx, &tool.BeforeToolArgs{
			ToolCallID:  call.ID,
			ToolName:    call.Name,
			Declaration: decl,
			Arguments:   argBytes,
		})
		if err != nil {
			return nil, err
		}
		if bRes != nil {
			if bRes.Context != nil {
				ctx = bRes.Context
			}
			if bRes.ModifiedArguments != nil {
				argBytes = bRes.ModifiedArguments
			}
			if bRes.CustomResult != nil {
				return bRes.CustomResult, nil
			}
		}
	}

	res, toolErr := t.Call(ctx, argBytes)
	if cbs != nil {
		aRes, err := cbs.RunAfterTool(ctx, &tool.AfterToolArgs{
			ToolCallID:  call.ID,
			ToolName:    call.Name,
			Declaration: decl,
			Arguments:   argBytes,
			Result:      res,
			Error:       toolErr,
		})
		if err != nil {
			return nil, err
		}
		if aRes != nil && aRes.CustomResult != nil {
			return aRes.CustomResult, nil
		}
	}
	return res, toolErr
}

// RedactJSON 将 JSON 载荷中的敏感键（含默认键名与 extraSensitiveKeys）递归替换为 "***"，
// 并按 maxRunes 安全截断（超过上限时末尾附加 "…"）；非合法 JSON 按原文本截断返回。
func RedactJSON(raw []byte, maxRunes int, extraSensitiveKeys ...string) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return ""
	}
	keys := defaultSensitiveKeys
	if len(extraSensitiveKeys) > 0 {
		keys = make([]string, 0, len(defaultSensitiveKeys)+len(extraSensitiveKeys))
		keys = append(keys, defaultSensitiveKeys...)
		for _, k := range extraSensitiveKeys {
			if lk := strings.ToLower(strings.TrimSpace(k)); lk != "" {
				keys = append(keys, lk)
			}
		}
	}
	var doc any
	if err := json.Unmarshal([]byte(trimmed), &doc); err != nil {
		return truncateRunes(trimmed, maxRunes)
	}
	redacted := redactValue(doc, keys)
	out, err := json.Marshal(redacted)
	if err != nil {
		return truncateRunes(trimmed, maxRunes)
	}
	return truncateRunes(string(out), maxRunes)
}

func (m *Middleware) popToolDuration(callID string) time.Duration {
	if callID == "" {
		return 0
	}
	m.mu.Lock()
	started, ok := m.toolStarted[callID]
	delete(m.toolStarted, callID)
	m.mu.Unlock()
	if !ok || started.IsZero() {
		return 0
	}
	return time.Since(started)
}

func (m *Middleware) emitStep(ctx context.Context, step Step) {
	if m.cfg.Observer.OnStep != nil {
		m.cfg.Observer.OnStep(ctx, step)
	}
}

func (m *Middleware) emitToolExec(ctx context.Context, exec ToolExecution) {
	if m.cfg.Observer.OnToolExecution != nil {
		m.cfg.Observer.OnToolExecution(ctx, exec)
	}
}

// redactValue 递归将匹配 sensitiveKeys 的字段值替换为 "***"。
func redactValue(v any, sensitiveKeys []string) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			if isSensitiveKey(k, sensitiveKeys) {
				out[k] = "***"
			} else {
				out[k] = redactValue(val, sensitiveKeys)
			}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = redactValue(item, sensitiveKeys)
		}
		return out
	default:
		return v
	}
}

func isSensitiveKey(key string, sensitiveKeys []string) bool {
	lk := strings.ToLower(key)
	for _, needle := range sensitiveKeys {
		if strings.Contains(lk, needle) {
			return true
		}
	}
	return false
}

// canonicalJSON 将 JSON 对象键序归一化，使不同空格或键序的相同参数命中同一签名。
func canonicalJSON(raw []byte) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return "{}"
	}
	var doc any
	if err := json.Unmarshal([]byte(trimmed), &doc); err != nil {
		return trimmed
	}
	b, err := json.Marshal(doc)
	if err != nil {
		return trimmed
	}
	return string(b)
}

func truncateRunes(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes]) + "…"
}

func summarizeModelResponse(rsp *model.Response) string {
	if rsp == nil || len(rsp.Choices) == 0 {
		return ""
	}
	msg := rsp.Choices[0].Message
	if len(msg.ToolCalls) > 0 {
		names := make([]string, 0, len(msg.ToolCalls))
		for _, tc := range msg.ToolCalls {
			if tc.Function.Name != "" {
				names = append(names, tc.Function.Name)
			}
		}
		if len(names) > 0 {
			return "tool_calls=[" + strings.Join(names, ", ") + "]"
		}
	}
	if txt := strings.TrimSpace(msg.Content); txt != "" {
		return "reply=" + truncateRunes(txt, 120)
	}
	return ""
}

// Package opsmcp 为 Tenon 应用提供开箱即用的只读运维诊断 MCP 工具集。
//
// 通过 Handler 挂载到应用的 /ops/mcp 路由，仅校验配置文件中的静态 Bearer 令牌，
// 不依赖应用的用户账号与权限体系；数据库工具直连主库并在只读事务、超时与脱敏护栏下执行。
//
//	if cfg.OpsToken != "" {
//		router.Handle("/ops/mcp", opsmcp.Handler(opsmcp.Options{
//			Name:       "app-ops",
//			Token:      cfg.OpsToken,
//			Doctor:     a.doctor,
//			DB:         a.db,
//			QueueAdmin: a.queueAdmin,
//			Schedule:   a.scheduleStore,
//			Redis:      a.rdb,
//			NATS:       a.nc,
//		}))
//	}
package opsmcp

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nats-io/nats.go"
	"github.com/redis/go-redis/v9"
	"github.com/uptrace/bun"

	"github.com/runforyou-ai/tenon/doctor"
	"github.com/runforyou-ai/tenon/errorx"
	"github.com/runforyou-ai/tenon/identity"
	"github.com/runforyou-ai/tenon/logging"
	"github.com/runforyou-ai/tenon/mcpx"
	"github.com/runforyou-ai/tenon/queue"
	"github.com/runforyou-ai/tenon/schedule"
)

const (
	// defaultQueryTimeout 是 ops_db_query 单条 SQL 的默认超时。
	defaultQueryTimeout = 3 * time.Second
	// defaultLockTimeout 是 ops_db_query 等待数据库锁的默认超时。
	defaultLockTimeout = 500 * time.Millisecond
	// defaultMaxRows 是 ops_db_query 默认返回的最大行数。
	defaultMaxRows = 50
	// hardMaxRows 是 ops_db_query 允许返回的行数硬上限。
	hardMaxRows = 200
	// defaultMaxCellLen 是单列或单个键值返回的最大字符数。
	defaultMaxCellLen = 500
	// defaultInfraTimeout 是读取 Redis、NATS、JetStream 状态的默认超时。
	defaultInfraTimeout = 3 * time.Second
	// defaultServerName 是 Handler 未指定 Name 时的默认 MCP 服务名。
	defaultServerName = "app-ops"
	// defaultInstructions 是 Handler 未指定 Instructions 时的默认模型说明。
	defaultInstructions = "线上只读排障工具集：可查看自检、数据库表结构与只读 SQL、队列、定时任务、Redis 与 NATS 状态。"
	// opsSubjectType 是静态排障令牌在认证上下文与审计日志中的主体类型。
	opsSubjectType = "ops"
	// opsSubjectID 是静态排障令牌在认证上下文与审计日志中的主体标识。
	opsSubjectID = "ops"
	// redactedValue 是敏感字段或敏感键脱敏后的占位文本。
	redactedValue = "[REDACTED]"
)

var (
	// ErrQueryRejected 表示查询在执行前被护栏拒绝（例如空语句、多语句或非只读语句）。
	ErrQueryRejected = errorx.Define(errorx.InvalidArgument, "ops.query_rejected")
	// ErrQueryFailed 表示数据库或外部依赖执行只读查询时返回错误。
	ErrQueryFailed = errorx.Define(errorx.InvalidArgument, "ops.query_failed")
)

// defaultSensitiveColumns 是默认脱敏的 SQL 列名关键词（不区分大小写，子串匹配）。
var defaultSensitiveColumns = []string{
	"password",
	"passwd",
	"hash",
	"secret",
	"token",
	"private_key",
	"api_key",
	"apikey",
	"access_key",
	"signing_key",
	"encryption_key",
	"credential",
	"totp",
	"recovery_code",
}

// sensitiveValuePrefixes 是按值前缀自动脱敏的凭据格式（如密码哈希与 PEM 私钥），防止通过列别名绕过列名脱敏。
var sensitiveValuePrefixes = []string{
	"$argon2id$",
	"$argon2i$",
	"$2a$",
	"$2b$",
	"$2y$",
	"-----BEGIN ",
}

// defaultSensitiveRedisKeys 是默认脱敏的 Redis 键名关键词（不区分大小写，子串匹配）。
var defaultSensitiveRedisKeys = []string{
	"session",
	"token",
	"secret",
	"password",
	"passwd",
	"credential",
	"api_key",
	"apikey",
	"private_key",
	"cookie",
	"oauth",
}

// Options 是 Handler 与 Register 的配置项。各项依赖均为可选，传入哪些依赖就登记对应的只读工具。
type Options struct {
	Name            string                // 可选：Handler 创建 MCP 服务时的名称，默认 "app-ops"
	Instructions    string                // 可选：Handler 给模型的工具说明，留空使用默认说明
	Token           string                // Handler 校验 Authorization: Bearer 的静态令牌（调用 Handler 时必填）
	ServerOptions   []mcpx.ServerOption   // 可选：传给 mcpx.New 的服务选项（例如 mcpx.WithTelemetry）
	Doctor          func() []doctor.Group // 可选：登记 ops_doctor
	DB              *bun.DB               // 可选：登记 ops_db_tables 与 ops_db_query（直连主库并在只读事务中执行）
	QueryTimeout    time.Duration         // ops_db_query 语句超时，默认 3s
	LockTimeout     time.Duration         // ops_db_query 锁等待超时，默认 500ms
	MaxRows         int                   // ops_db_query 默认返回行数上限，默认 50，最大 200
	MaxCellLen      int                   // 单元格、载荷与键值截断长度（字符数），默认 500
	RedactColumns   []string              // 额外需要脱敏的 SQL 列名关键词（不区分大小写子串匹配）
	QueueDB         *bun.DB               // 可选：队列数据库（用于 ops_queue_status 与 ops_queue_failed）；留空且设置了 QueueAdmin 时自动复用 DB
	QueueAdmin      *queue.Admin          // 可选：让 ops_queue_status 包含 JetStream 各 topic 状态
	Schedule        schedule.Store        // 可选：登记 ops_schedule_status
	Redis           redis.UniversalClient // 可选：登记 ops_redis_info、ops_redis_scan 与 ops_redis_get
	RedactRedisKeys []string              // 额外需要脱敏的 Redis 键名关键词（不区分大小写子串匹配）
	NATS            *nats.Conn            // 可选：登记 ops_nats_status
	Logger          *slog.Logger          // 记录运维工具调用审计日志；nil 表示 slog.Default()
}

// kit 保存规范化后的依赖与安全护栏参数。
type kit struct {
	logger          *slog.Logger
	doctor          func() []doctor.Group
	db              *bun.DB
	queryTimeout    time.Duration
	lockTimeout     time.Duration
	maxRows         int
	maxCellLen      int
	redactColumns   []string
	queueDB         *bun.DB
	queueAdmin      *queue.Admin
	schedule        schedule.Store
	rdb             redis.UniversalClient
	redactRedisKeys []string
	nc              *nats.Conn
}

// Handler 返回挂载在 /ops/mcp 的只读运维排障 MCP HTTP 处理器。
// 处理器仅校验 Authorization: Bearer <opts.Token>（常量时间比对），不依赖应用的账号与权限体系；
// opts.Token 为空时 panic（应用层应在配置了 ops_token 时才挂载该路由）。
func Handler(opts Options) http.Handler {
	token := strings.TrimSpace(opts.Token)
	if token == "" {
		panic("opsmcp: token is required")
	}
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = defaultServerName
	}
	instructions := strings.TrimSpace(opts.Instructions)
	if instructions == "" {
		instructions = defaultInstructions
	}
	srv := mcpx.New(mcpx.Options{
		Name:         name,
		Instructions: instructions,
		Logger:       opts.Logger,
	}, opts.ServerOptions...)
	Register(srv, opts)
	expected := []byte(token)
	opsSub := identity.Subject{Type: opsSubjectType, ID: opsSubjectID, Method: "bearer"}
	return mcpx.Handler(srv, mcpx.HandlerOptions{
		Validate: func(_ context.Context, raw string) (identity.Subject, error) {
			if subtle.ConstantTimeCompare([]byte(raw), expected) != 1 {
				return identity.Subject{}, nil
			}
			return opsSub, nil
		},
		Accounts: identity.Accounts{
			opsSubjectType: func(_ context.Context, sub identity.Subject) (identity.Subject, error) {
				return sub, nil
			},
		},
	})
}

// Register 按 opts 中提供的依赖向 srv 登记对应的只读运维诊断工具。srv 为 nil 时 panic。
func Register(srv *mcpx.Server, opts Options) {
	if srv == nil {
		panic("opsmcp: nil server")
	}
	k := newKit(opts)
	if k.doctor != nil {
		k.registerDoctor(srv)
	}
	if k.db != nil {
		k.registerDB(srv)
	}
	if k.queueDB != nil || k.queueAdmin != nil {
		k.registerQueue(srv)
	}
	if k.schedule != nil {
		k.registerSchedule(srv)
	}
	if k.rdb != nil {
		k.registerRedis(srv)
	}
	if k.nc != nil {
		k.registerNATS(srv)
	}
}

// newKit 补齐默认值并合并内置与自定义的脱敏关键词。
func newKit(opts Options) *kit {
	queryTimeout := opts.QueryTimeout
	if queryTimeout <= 0 {
		queryTimeout = defaultQueryTimeout
	}
	lockTimeout := opts.LockTimeout
	if lockTimeout <= 0 {
		lockTimeout = defaultLockTimeout
	}
	maxRows := opts.MaxRows
	if maxRows <= 0 {
		maxRows = defaultMaxRows
	}
	if maxRows > hardMaxRows {
		maxRows = hardMaxRows
	}
	maxCellLen := opts.MaxCellLen
	if maxCellLen <= 0 {
		maxCellLen = defaultMaxCellLen
	}
	queueDB := opts.QueueDB
	if queueDB == nil && opts.QueueAdmin != nil {
		queueDB = opts.DB
	}
	return &kit{
		logger:          logging.Or(opts.Logger).With(logging.AttrComponent, "opsmcp"),
		doctor:          opts.Doctor,
		db:              opts.DB,
		queryTimeout:    queryTimeout,
		lockTimeout:     lockTimeout,
		maxRows:         maxRows,
		maxCellLen:      maxCellLen,
		redactColumns:   mergePatterns(defaultSensitiveColumns, opts.RedactColumns),
		queueDB:         queueDB,
		queueAdmin:      opts.QueueAdmin,
		schedule:        opts.Schedule,
		rdb:             opts.Redis,
		redactRedisKeys: mergePatterns(defaultSensitiveRedisKeys, opts.RedactRedisKeys),
		nc:              opts.NATS,
	}
}

// tool 构造统一的只读工具描述。
func (k *kit) tool(name, title, desc string) mcpx.Tool {
	return mcpx.Tool{
		Name:        name,
		Title:       title,
		Description: desc,
		ReadOnly:    true,
	}
}

// audit 记录运维工具的调用日志，附带调用主体与附加属性。
func (k *kit) audit(ctx context.Context, tool string, attrs ...any) {
	sub, _ := identity.FromContext(ctx)
	args := make([]any, 0, len(attrs)+4)
	args = append(args, "tool", tool, "actor", sub.Ref())
	args = append(args, attrs...)
	k.logger.InfoContext(ctx, "ops tool called", args...)
}

// registerDoctor 登记运行环境自检工具 ops_doctor。
func (k *kit) registerDoctor(srv *mcpx.Server) {
	type doctorArgs struct{}
	mcpx.Register(srv, k.tool(
		"ops_doctor",
		"运行环境自检",
		"运行应用装配的全部 doctor 自检项（数据库、迁移、队列、存储、Redis 等），返回每项的通过/警告/失败状态及修复建议。",
	), func(ctx context.Context, _ doctorArgs) (doctor.DoctorReport, error) {
		k.audit(ctx, "ops_doctor")
		return doctor.Run(ctx, k.doctor()...), nil
	})
}

// mergePatterns 合并并归一化小写关键词列表，跳过空字符串。
func mergePatterns(base, extra []string) []string {
	out := make([]string, 0, len(base)+len(extra))
	for _, p := range base {
		if s := strings.ToLower(strings.TrimSpace(p)); s != "" {
			out = append(out, s)
		}
	}
	for _, p := range extra {
		if s := strings.ToLower(strings.TrimSpace(p)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// matchesAny 报告 name（忽略大小写）是否包含 patterns 中的任一子串。
func matchesAny(name string, patterns []string) bool {
	lower := strings.ToLower(name)
	for _, p := range patterns {
		if strings.Contains(lower, p) {
			return true
		}
	}
	return false
}

// truncateString 将字符串按最大字符数截断并附加省略标记。
func truncateString(s string, maxChars int) string {
	if maxChars <= 0 || utf8.RuneCountInString(s) <= maxChars {
		return s
	}
	var b strings.Builder
	b.Grow(maxChars + 16)
	n := 0
	for _, r := range s {
		if n >= maxChars {
			break
		}
		b.WriteRune(r)
		n++
	}
	b.WriteString("…(truncated)")
	return b.String()
}

// queryErr 将依赖查询或扫描的内部错误包装为 ErrQueryFailed。
func queryErr(err error) error {
	return ErrQueryFailed.Wrap(err, errorx.Public("reason", err.Error()))
}

// redactJSONValue 递归脱敏 JSON 对象中的敏感键名及敏感值。
func (k *kit) redactJSONValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for key, val := range x {
			if matchesAny(key, k.redactColumns) {
				out[key] = redactedValue
				continue
			}
			out[key] = k.redactJSONValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = k.redactJSONValue(val)
		}
		return out
	case string:
		if isSensitiveValue(x) {
			return redactedValue
		}
		return x
	default:
		return x
	}
}

// redactMetadata 对失败任务元数据中的敏感键名与敏感值脱敏。
func (k *kit) redactMetadata(meta map[string]string) map[string]string {
	if len(meta) == 0 {
		return nil
	}
	out := make(map[string]string, len(meta))
	for key, val := range meta {
		if matchesAny(key, k.redactColumns) || isSensitiveValue(val) {
			out[key] = redactedValue
		} else {
			out[key] = truncateString(val, k.maxCellLen)
		}
	}
	return out
}

// redactPayload 对失败任务载荷中的 JSON 敏感字段与敏感凭据脱敏并截断。
func (k *kit) redactPayload(raw []byte) string {
	if !utf8.Valid(raw) {
		return "<binary payload>"
	}
	s := string(raw)
	if isSensitiveValue(s) {
		return redactedValue
	}
	trimmed := strings.TrimSpace(s)
	if (strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[")) && json.Valid(raw) {
		var v any
		if json.Unmarshal(raw, &v) == nil {
			if encoded, err := json.Marshal(k.redactJSONValue(v)); err == nil {
				s = string(encoded)
			}
		}
	}
	return truncateString(s, k.maxCellLen)
}

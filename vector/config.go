package vector

import (
	"net"
	"strconv"
	"strings"

	"github.com/cockroachdb/errors"
	"github.com/qdrant/go-client/qdrant"
)

// DefaultPort 是 Qdrant gRPC 服务的默认端口。
const DefaultPort = 6334

// Config 是 Qdrant 向量数据库的连接与集合隔离配置。
type Config struct {
	Addr   string `yaml:"addr"`    // Qdrant gRPC 地址，例如 127.0.0.1:6334；只填主机名时使用 DefaultPort
	APIKey string `yaml:"api_key"` // 可选：Qdrant API 密钥
	TLS    bool   `yaml:"tls"`     // 是否启用 TLS
	Prefix string `yaml:"prefix"`  // collection 名称前缀，隔离多项目或 worktree
}

// Validate 检查集合名称前缀格式以及地址格式。
func (c Config) Validate() error {
	if !validPrefix.MatchString(c.Prefix) {
		return errors.Newf("vector: invalid collection prefix %q", c.Prefix)
	}
	if strings.TrimSpace(c.Addr) != "" {
		if _, _, err := parseAddr(c.Addr); err != nil {
			return err
		}
	}
	return nil
}

// OpenClient 按 cfg 打开连接 Qdrant gRPC 的客户端；cfg.Addr 为空或格式非法时返回错误。
func OpenClient(cfg Config) (*qdrant.Client, error) {
	if !validPrefix.MatchString(cfg.Prefix) {
		return nil, errors.Newf("vector: invalid collection prefix %q", cfg.Prefix)
	}
	host, port, err := parseAddr(cfg.Addr)
	if err != nil {
		return nil, err
	}
	client, err := qdrant.NewClient(&qdrant.Config{
		Host:                   host,
		Port:                   port,
		APIKey:                 strings.TrimSpace(cfg.APIKey),
		UseTLS:                 cfg.TLS,
		SkipCompatibilityCheck: true,
	})
	if err != nil {
		return nil, errors.Wrap(err, "vector: open qdrant client")
	}
	return client, nil
}

// parseAddr 解析 Qdrant host[:port] 地址；未指定端口时使用 DefaultPort。
func parseAddr(raw string) (string, int, error) {
	addr := strings.TrimSpace(raw)
	if addr == "" {
		return "", 0, errors.New("vector: qdrant addr is required")
	}
	if !strings.Contains(addr, ":") {
		return addr, DefaultPort, nil
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return "", 0, errors.Wrapf(err, "vector: invalid qdrant addr %q", raw)
	}
	if strings.TrimSpace(host) == "" {
		return "", 0, errors.Newf("vector: empty qdrant host in %q", raw)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return "", 0, errors.Newf("vector: invalid qdrant port in %q", raw)
	}
	return host, port, nil
}

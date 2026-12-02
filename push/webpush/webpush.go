// Package webpush 按 RFC 8291（aes128gcm 内容加密）与 RFC 8292（VAPID JWT 认证）
// 向浏览器的 Web Push 端点直接投递推送通知，实现 push.Provider 接口。
package webpush

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cockroachdb/errors"
	"golang.org/x/sync/errgroup"

	"github.com/runforyou-ai/tenon/outbound"
	"github.com/runforyou-ai/tenon/push"
	"github.com/runforyou-ai/tenon/queue"
)

const (
	// Timeout 是单次请求浏览器推送服务的超时时间。
	Timeout = 10 * time.Second

	// DefaultTTL 是消息未指定 TTL 时传给推送服务的默认保留时长（RFC 8030）。
	DefaultTTL = 24 * time.Hour

	// MaxPayloadSize 是 RFC 8291 aes128gcm 单记录（4096 字节）内可承载的最大明文字节数。
	MaxPayloadSize = maxRecordSize - headerSize - paddingDelimiterSize - gcmTagSize

	maxRecordSize        = 4096
	saltSize             = 16
	publicKeySize        = 65
	privateKeySize       = 32
	authSecretSize       = 16
	headerSize           = saltSize + 4 + 1 + publicKeySize
	paddingDelimiterSize = 1
	gcmTagSize           = 16
	maxConcurrency       = 16
	vapidTokenLifetime   = 12 * time.Hour
)

// Config 是 Web Push 的 VAPID 身份配置。
// PublicKey 与 PrivateKey 是一对 P-256 密钥，采用 Base64URL 无填充编码。
type Config struct {
	PublicKey  string `yaml:"public_key"`  // VAPID P-256 未压缩公钥（65 字节，Base64URL）。
	PrivateKey string `yaml:"private_key"` // VAPID P-256 私钥标量（32 字节，Base64URL）。
	Subject    string `yaml:"subject"`     // 运维联系地址，须为 mailto: 邮箱或 https:// URL（RFC 8292）。
}

// Validate 检查 VAPID 密钥与联系地址是否合法、公私钥是否匹配。
func (c Config) Validate() error {
	if _, _, _, err := c.parse(); err != nil {
		return err
	}
	return nil
}

// parse 解码并校验 Config 中的 VAPID 密钥与联系地址，返回标准化后的公钥串、私钥和 subject。
func (c Config) parse() (pubEncoded string, priv *ecdsa.PrivateKey, subject string, err error) {
	subject = strings.TrimSpace(c.Subject)
	if err := validateSubject(subject); err != nil {
		return "", nil, "", err
	}
	pubBytes, err := decodeBase64URL(c.PublicKey)
	if err != nil {
		return "", nil, "", errors.Wrap(err, "webpush: decode public_key")
	}
	if len(pubBytes) != publicKeySize {
		return "", nil, "", errors.Newf("webpush: public_key must decode to %d bytes", publicKeySize)
	}
	ecdhPub, err := ecdh.P256().NewPublicKey(pubBytes)
	if err != nil {
		return "", nil, "", errors.Wrap(err, "webpush: invalid public_key")
	}
	privBytes, err := decodeBase64URL(c.PrivateKey)
	if err != nil {
		return "", nil, "", errors.Wrap(err, "webpush: decode private_key")
	}
	if len(privBytes) != privateKeySize {
		return "", nil, "", errors.Newf("webpush: private_key must decode to %d bytes", privateKeySize)
	}
	ecdhPriv, err := ecdh.P256().NewPrivateKey(privBytes)
	if err != nil {
		return "", nil, "", errors.Wrap(err, "webpush: invalid private_key")
	}
	if !bytes.Equal(ecdhPriv.PublicKey().Bytes(), ecdhPub.Bytes()) {
		return "", nil, "", errors.New("webpush: public_key and private_key do not match")
	}
	priv, err = ecdsa.ParseRawPrivateKey(elliptic.P256(), privBytes)
	if err != nil {
		return "", nil, "", errors.Wrap(err, "webpush: parse ECDSA private_key")
	}
	return base64.RawURLEncoding.EncodeToString(ecdhPub.Bytes()), priv, subject, nil
}

// GenerateVAPIDKeys 生成一对新的 P-256 VAPID 公私钥，返回 Base64URL 无填充字符串。
func GenerateVAPIDKeys() (publicKey, privateKey string, err error) {
	priv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", errors.Wrap(err, "webpush: generate VAPID key")
	}
	return base64.RawURLEncoding.EncodeToString(priv.PublicKey().Bytes()),
		base64.RawURLEncoding.EncodeToString(priv.Bytes()),
		nil
}

// Keys 是浏览器 PushSubscription.toJSON().keys 中的加密密钥。
type Keys struct {
	P256DH string `json:"p256dh"` // 浏览器 P-256 未压缩公钥（65 字节，Base64URL）。
	Auth   string `json:"auth"`   // 浏览器认证密钥（16 字节，Base64URL）。
}

// Subscription 是浏览器 PushManager.subscribe() 返回的订阅信息。
type Subscription struct {
	Endpoint string `json:"endpoint"`
	Keys     Keys   `json:"keys"`
}

// Validate 校验订阅地址与加密密钥，并返回解码后的浏览器公钥和认证密钥。
func (s Subscription) Validate() (uaPublic, authSecret []byte, err error) {
	u, err := url.Parse(strings.TrimSpace(s.Endpoint))
	if err != nil {
		return nil, nil, errors.Wrap(err, "webpush: parse endpoint")
	}
	if u.Scheme != "https" || u.Host == "" {
		return nil, nil, errors.New("webpush: endpoint must be an https URL with host")
	}
	uaPublic, err = decodeBase64URL(s.Keys.P256DH)
	if err != nil {
		return nil, nil, errors.Wrap(err, "webpush: decode p256dh")
	}
	if len(uaPublic) != publicKeySize {
		return nil, nil, errors.Newf("webpush: p256dh must decode to %d bytes", publicKeySize)
	}
	if _, err := ecdh.P256().NewPublicKey(uaPublic); err != nil {
		return nil, nil, errors.Wrap(err, "webpush: invalid p256dh key")
	}
	authSecret, err = decodeBase64URL(s.Keys.Auth)
	if err != nil {
		return nil, nil, errors.Wrap(err, "webpush: decode auth")
	}
	if len(authSecret) != authSecretSize {
		return nil, nil, errors.Newf("webpush: auth must decode to %d bytes", authSecretSize)
	}
	return uaPublic, authSecret, nil
}

// Token 将合法的订阅信息规范序列化为供 push.Register 存储的 token JSON。
func (s Subscription) Token() (string, error) {
	if _, _, err := s.Validate(); err != nil {
		return "", err
	}
	raw, err := json.Marshal(Subscription{
		Endpoint: strings.TrimSpace(s.Endpoint),
		Keys: Keys{
			P256DH: strings.TrimRight(strings.TrimSpace(s.Keys.P256DH), "="),
			Auth:   strings.TrimRight(strings.TrimSpace(s.Keys.Auth), "="),
		},
	})
	if err != nil {
		return "", errors.Wrap(err, "webpush: marshal subscription")
	}
	return string(raw), nil
}

// ParseSubscription 从 push_devices 中存储的 token JSON 解析并校验浏览器订阅。
func ParseSubscription(token string) (Subscription, error) {
	var s Subscription
	if err := json.Unmarshal([]byte(token), &s); err != nil {
		return Subscription{}, errors.Wrap(err, "webpush: unmarshal subscription")
	}
	if _, _, err := s.Validate(); err != nil {
		return Subscription{}, err
	}
	return s, nil
}

// Provider 通过浏览器推送服务（FCM、Apple Push、Mozilla Autopush 等）投递 push.Web 批次通知。
type Provider struct {
	pubKey  string
	privKey *ecdsa.PrivateKey
	subject string
	http    *http.Client
}

// New 创建 Web Push Provider。httpClient 为 nil 时使用 outbound.New 创建带 SSRF 防护与 443 端口限制的客户端。
func New(cfg Config, httpClient *http.Client) (*Provider, error) {
	pubKey, privKey, subject, err := cfg.parse()
	if err != nil {
		return nil, err
	}
	if httpClient == nil {
		httpClient = outbound.New(outbound.Options{
			Timeout: Timeout,
			Ports:   []uint16{443},
		})
	}
	return &Provider{
		pubKey:  pubKey,
		privKey: privKey,
		subject: subject,
		http:    httpClient,
	}, nil
}

// wirePayload 是加密后发送给 Service Worker push 事件的 JSON 结构。
type wirePayload struct {
	Title string            `json:"title"`
	Body  string            `json:"body"`
	Tag   string            `json:"tag,omitempty"`
	Icon  string            `json:"icon,omitempty"`
	Badge *int              `json:"badge,omitempty"`
	Data  map[string]string `json:"data,omitempty"`
}

// deliveryOutcome 记录批内单台设备的推送结果分类。
type deliveryOutcome struct {
	invalid   bool
	permanent error
	retry     error
}

// Push 向批次中的所有浏览器订阅并行投递同一条通知。
// 遇到 404/410 失效订阅时，通过 *push.InvalidTokensError 返回给 Deliverer 清理设备表；
// 配置错误或端点被 SSRF 策略拦截时返回 queue.Permanent；网络错误、429、5xx 返回可重试错误。
func (p *Provider) Push(ctx context.Context, b push.Batch) error {
	if b.Platform != push.Web {
		return queue.Permanent(errors.Newf("webpush: unsupported platform %s", b.Platform))
	}
	if len(b.Tokens) == 0 {
		return nil
	}
	plaintext, err := json.Marshal(wirePayload{
		Title: b.Message.Title,
		Body:  b.Message.Body,
		Tag:   b.Message.Tag,
		Icon:  b.Message.Icon,
		Badge: b.Message.Badge,
		Data:  b.Message.Data,
	})
	if err != nil {
		return queue.Permanent(errors.Wrap(err, "webpush: marshal payload"))
	}
	if len(plaintext) > MaxPayloadSize {
		return queue.Permanent(errors.Newf("webpush: payload %d bytes exceeds limit %d", len(plaintext), MaxPayloadSize))
	}
	ttl := ttlSeconds(b.Expires, time.Now())

	outcomes := make([]deliveryOutcome, len(b.Tokens))
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(maxConcurrency)
	for i, token := range b.Tokens {
		g.Go(func() error {
			outcomes[i] = p.pushOne(gctx, token, plaintext, ttl)
			return nil
		})
	}
	_ = g.Wait()

	var invalidTokens []string
	var permanentErrs, retryErrs []error
	for i, res := range outcomes {
		if res.invalid {
			invalidTokens = append(invalidTokens, b.Tokens[i])
		}
		if res.permanent != nil {
			permanentErrs = append(permanentErrs, res.permanent)
		}
		if res.retry != nil {
			retryErrs = append(retryErrs, res.retry)
		}
	}

	var cause error
	if len(retryErrs) > 0 {
		for _, err := range permanentErrs {
			retryErrs = append(retryErrs, errors.Newf("%s", err.Error()))
		}
		cause = errors.Join(retryErrs...)
	} else if len(permanentErrs) > 0 {
		cause = queue.Permanent(errors.Join(permanentErrs...))
	}

	if len(invalidTokens) > 0 {
		return &push.InvalidTokensError{
			Platform: push.Web,
			Tokens:   invalidTokens,
			Cause:    cause,
		}
	}
	return cause
}

// pushOne 向单个浏览器订阅发送一次加密推送请求。
func (p *Provider) pushOne(ctx context.Context, token string, plaintext []byte, ttl int) deliveryOutcome {
	var sub Subscription
	if err := json.Unmarshal([]byte(token), &sub); err != nil {
		return deliveryOutcome{invalid: true}
	}
	uaPub, authSecret, err := sub.Validate()
	if err != nil {
		return deliveryOutcome{invalid: true}
	}
	body, err := encryptPayload(plaintext, uaPub, authSecret)
	if err != nil {
		return deliveryOutcome{permanent: queue.Permanent(err)}
	}
	u, _ := url.Parse(sub.Endpoint)
	aud := u.Scheme + "://" + u.Host
	authHeader, err := vapidAuthorizationWith(aud, p.subject, p.pubKey, p.privKey, time.Now())
	if err != nil {
		return deliveryOutcome{permanent: queue.Permanent(err)}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sub.Endpoint, bytes.NewReader(body))
	if err != nil {
		return deliveryOutcome{permanent: queue.Permanent(errors.Wrap(err, "webpush: build request"))}
	}
	req.Header.Set("Authorization", authHeader)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("TTL", strconv.Itoa(ttl))
	req.Header.Set("Urgency", "normal")

	resp, err := p.http.Do(req)
	if err != nil {
		if errors.Is(err, outbound.ErrForbidden) {
			return deliveryOutcome{permanent: queue.Permanent(errors.Wrap(err, "webpush: endpoint forbidden"))}
		}
		return deliveryOutcome{retry: errors.Wrap(err, "webpush: post endpoint")}
	}
	defer resp.Body.Close()

	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return deliveryOutcome{}
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		return deliveryOutcome{invalid: true}
	case resp.StatusCode == http.StatusTooManyRequests:
		return deliveryOutcome{retry: retryAfterError(resp)}
	case resp.StatusCode >= 400 && resp.StatusCode < 500:
		msg := readErrorSnippet(resp.Body)
		return deliveryOutcome{permanent: queue.Permanent(errors.Newf("webpush: status %d (%s)", resp.StatusCode, msg))}
	default:
		msg := readErrorSnippet(resp.Body)
		return deliveryOutcome{retry: errors.Newf("webpush: status %d (%s)", resp.StatusCode, msg)}
	}
}

// encryptPayload 按 RFC 8291（aes128gcm）生成临时盐与 P-256 密钥对，加密推送明文。
func encryptPayload(plaintext, uaPublic, authSecret []byte) ([]byte, error) {
	asPriv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: generate ephemeral key")
	}
	salt := make([]byte, saltSize)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return nil, errors.Wrap(err, "webpush: generate salt")
	}
	return encryptPayloadWith(plaintext, uaPublic, authSecret, asPriv, salt)
}

// encryptPayloadWith 使用给定的应用服务临时私钥和 16 字节盐执行 RFC 8291 加密，方便单元测试验证向量。
func encryptPayloadWith(plaintext, uaPublic, authSecret []byte, asPriv *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	if len(salt) != saltSize {
		return nil, errors.Newf("webpush: salt must be %d bytes", saltSize)
	}
	uaKey, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: parse ua public key")
	}
	ecdhSecret, err := asPriv.ECDH(uaKey)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: ECDH failed")
	}

	// RFC 8291 Section 3.3：从 ECDH 共享密钥与浏览器 auth secret 派生 IKM。
	prkKey, err := hkdf.Extract(sha256.New, ecdhSecret, authSecret)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: hkdf extract key")
	}
	asPub := asPriv.PublicKey().Bytes()
	info := make([]byte, 0, len("WebPush: info\x00")+len(uaPublic)+len(asPub))
	info = append(info, "WebPush: info\x00"...)
	info = append(info, uaPublic...)
	info = append(info, asPub...)
	ikm, err := hkdf.Expand(sha256.New, prkKey, string(info), 32)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: hkdf expand ikm")
	}

	// RFC 8291 Section 3.4：按 salt 派生 CEK（16 字节）与 Nonce（12 字节）。
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: hkdf extract content")
	}
	cek, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: hkdf expand cek")
	}
	nonce, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: hkdf expand nonce")
	}

	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: aes cipher")
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, errors.Wrap(err, "webpush: aes gcm")
	}

	// 单记录末尾附加 0x02 分隔符后加密，输出 86 字节内容加密头 + 密文。
	padded := make([]byte, len(plaintext)+1)
	copy(padded, plaintext)
	padded[len(plaintext)] = 0x02

	out := make([]byte, headerSize, headerSize+len(padded)+gcmTagSize)
	copy(out[:saltSize], salt)
	binary.BigEndian.PutUint32(out[saltSize:saltSize+4], maxRecordSize)
	out[saltSize+4] = byte(len(asPub))
	copy(out[saltSize+5:headerSize], asPub)
	return gcm.Seal(out, nonce, padded, nil), nil
}

// vapidAuthorizationWith 按 RFC 8292 生成 ES256 签名的 VAPID Authorization 请求头。
func vapidAuthorizationWith(aud, subject, pubKey string, privKey *ecdsa.PrivateKey, now time.Time) (string, error) {
	header, _ := json.Marshal(struct {
		Typ string `json:"typ"`
		Alg string `json:"alg"`
	}{Typ: "JWT", Alg: "ES256"})
	claims, err := json.Marshal(struct {
		Aud string `json:"aud"`
		Exp int64  `json:"exp"`
		Sub string `json:"sub"`
	}{
		Aud: aud,
		Exp: now.Add(vapidTokenLifetime).Unix(),
		Sub: subject,
	})
	if err != nil {
		return "", errors.Wrap(err, "webpush: marshal VAPID claims")
	}

	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(signingInput))
	r, s, err := ecdsa.Sign(rand.Reader, privKey, digest[:])
	if err != nil {
		return "", errors.Wrap(err, "webpush: sign VAPID JWT")
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])

	jwt := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)
	return fmt.Sprintf("vapid t=%s, k=%s", jwt, pubKey), nil
}

// validateSubject 校验 RFC 8292 要求的 VAPID sub 声明（mailto: 或 https://）。
func validateSubject(subject string) error {
	if subject == "" {
		return errors.New("webpush: subject is required")
	}
	if addr, ok := strings.CutPrefix(subject, "mailto:"); ok {
		parsed, err := mail.ParseAddress(addr)
		if err != nil || parsed.Address != addr || !strings.Contains(parsed.Address, "@") {
			return errors.New("webpush: invalid mailto subject")
		}
		return nil
	}
	u, err := url.Parse(subject)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return errors.New("webpush: subject must be mailto: or https:// URL")
	}
	return nil
}

// decodeBase64URL 解码可省略或带末尾填充的 Base64URL 字符串。
func decodeBase64URL(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(strings.TrimSpace(s), "="))
}

// ttlSeconds 计算通知剩余存活秒数，未指定过期时间时回退 DefaultTTL。
func ttlSeconds(expires, now time.Time) int {
	if expires.IsZero() {
		return int(DefaultTTL.Seconds())
	}
	d := expires.Sub(now)
	if d <= 0 {
		return 0
	}
	return int(d.Seconds())
}

// retryAfterError 把推送服务的 429 响应转换为重试错误，解析整数秒级 Retry-After 头。
func retryAfterError(resp *http.Response) error {
	base := errors.New("webpush: rate limited (429)")
	if secs, err := strconv.Atoi(strings.TrimSpace(resp.Header.Get("Retry-After"))); err == nil && secs > 0 {
		return queue.RetryAfter(base, time.Duration(secs)*time.Second)
	}
	return base
}

// readErrorSnippet 读取错误响应的前 256 字节作为诊断信息。
func readErrorSnippet(r io.Reader) string {
	b, _ := io.ReadAll(io.LimitReader(r, 256))
	return strings.TrimSpace(string(b))
}

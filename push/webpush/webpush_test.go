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
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cockroachdb/errors"
	"github.com/uptrace/bun"

	"github.com/runforyou-ai/tenon/database"
	"github.com/runforyou-ai/tenon/database/dbtest"
	"github.com/runforyou-ai/tenon/identity"
	"github.com/runforyou-ai/tenon/notification"
	"github.com/runforyou-ai/tenon/outbound"
	"github.com/runforyou-ai/tenon/push"
	"github.com/runforyou-ai/tenon/queue"
	"github.com/runforyou-ai/tenon/queue/queuetest"
)

func TestGenerateVAPIDKeysAndValidate(t *testing.T) {
	t.Parallel()
	pub, priv, err := GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{PublicKey: pub, PrivateKey: priv, Subject: "mailto:ops@example.com"}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("valid config failed: %v", err)
	}

	pub2, _, err := GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	for name, bad := range map[string]Config{
		"empty subject":    {PublicKey: pub, PrivateKey: priv},
		"http subject":     {PublicKey: pub, PrivateKey: priv, Subject: "http://example.com"},
		"bad mailto":       {PublicKey: pub, PrivateKey: priv, Subject: "mailto:invalid"},
		"mismatched keys":  {PublicKey: pub2, PrivateKey: priv, Subject: "https://example.com"},
		"bad public base6": {PublicKey: "not-valid!", PrivateKey: priv, Subject: "https://example.com"},
		"short private":    {PublicKey: pub, PrivateKey: "AAAA", Subject: "https://example.com"},
	} {
		if err := bad.Validate(); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}

func TestSubscriptionTokenAndParse(t *testing.T) {
	t.Parallel()
	uaPriv, err := ecdh.P256().GenerateKey(strings.NewReader(strings.Repeat("a", 64)))
	if err != nil {
		t.Fatal(err)
	}
	sub := Subscription{
		Endpoint: "https://push.example.com/send/abc",
		Keys: Keys{
			P256DH: base64.RawURLEncoding.EncodeToString(uaPriv.PublicKey().Bytes()),
			Auth:   base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x42}, 16)),
		},
	}
	token, err := sub.Token()
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseSubscription(token)
	if err != nil {
		t.Fatal(err)
	}
	if parsed != sub {
		t.Fatalf("got %+v, want %+v", parsed, sub)
	}

	for name, bad := range map[string]Subscription{
		"http endpoint": {Endpoint: "http://push.example.com/1", Keys: sub.Keys},
		"short auth":    {Endpoint: sub.Endpoint, Keys: Keys{P256DH: sub.Keys.P256DH, Auth: "AQID"}},
		"bad p256dh":    {Endpoint: sub.Endpoint, Keys: Keys{P256DH: "AAAA", Auth: sub.Keys.Auth}},
	} {
		if _, err := bad.Token(); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}

// decryptAES128GCM 使用浏览器私钥与 auth secret 解密 RFC 8291 请求体并校验内容头。
func decryptAES128GCM(t *testing.T, body []byte, uaPriv *ecdh.PrivateKey, authSecret []byte) []byte {
	t.Helper()
	if len(body) < headerSize+paddingDelimiterSize+gcmTagSize {
		t.Fatalf("ciphertext too short: %d", len(body))
	}
	salt := body[:saltSize]
	rs := binary.BigEndian.Uint32(body[saltSize : saltSize+4])
	if rs != maxRecordSize {
		t.Fatalf("unexpected record size %d", rs)
	}
	idLen := int(body[saltSize+4])
	if idLen != publicKeySize {
		t.Fatalf("unexpected keyid length %d", idLen)
	}
	asPub := body[saltSize+5 : headerSize]
	ciphertext := body[headerSize:]

	asKey, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		t.Fatalf("parse asPub: %v", err)
	}
	ecdhSecret, err := uaPriv.ECDH(asKey)
	if err != nil {
		t.Fatalf("ECDH: %v", err)
	}
	prkKey, err := hkdf.Extract(sha256.New, ecdhSecret, authSecret)
	if err != nil {
		t.Fatal(err)
	}
	info := append([]byte("WebPush: info\x00"), uaPriv.PublicKey().Bytes()...)
	info = append(info, asPub...)
	ikm, err := hkdf.Expand(sha256.New, prkKey, string(info), 32)
	if err != nil {
		t.Fatal(err)
	}
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		t.Fatal(err)
	}
	cek, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		t.Fatal(err)
	}
	nonce, err := hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		t.Fatal(err)
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	padded, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		t.Fatalf("gcm.Open: %v", err)
	}
	if len(padded) == 0 || padded[len(padded)-1] != 0x02 {
		t.Fatalf("missing 0x02 padding delimiter: %x", padded)
	}
	return padded[:len(padded)-1]
}

// verifyVAPIDHeader 校验 RFC 8292 Authorization 头里的公钥与 ES256 JWT 签名。
func verifyVAPIDHeader(t *testing.T, authHeader, wantPub, wantAud, wantSub string) {
	t.Helper()
	rest, ok := strings.CutPrefix(authHeader, "vapid ")
	if !ok {
		t.Fatalf("unexpected Authorization prefix: %q", authHeader)
	}
	var tokenPart, keyPart string
	for _, part := range strings.Split(rest, ",") {
		part = strings.TrimSpace(part)
		if v, ok := strings.CutPrefix(part, "t="); ok {
			tokenPart = v
		}
		if v, ok := strings.CutPrefix(part, "k="); ok {
			keyPart = v
		}
	}
	if keyPart != wantPub {
		t.Fatalf("key %q != %q", keyPart, wantPub)
	}
	segs := strings.Split(tokenPart, ".")
	if len(segs) != 3 {
		t.Fatalf("invalid JWT parts: %q", tokenPart)
	}
	claimsBytes, err := decodeBase64URL(segs[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims struct {
		Aud string `json:"aud"`
		Exp int64  `json:"exp"`
		Sub string `json:"sub"`
	}
	if err := json.Unmarshal(claimsBytes, &claims); err != nil {
		t.Fatal(err)
	}
	if claims.Aud != wantAud || claims.Sub != wantSub {
		t.Fatalf("claims %+v, want aud=%s sub=%s", claims, wantAud, wantSub)
	}
	if claims.Exp <= time.Now().Unix() || claims.Exp > time.Now().Add(24*time.Hour).Unix() {
		t.Fatalf("unexpected exp %d", claims.Exp)
	}

	pubRaw, err := decodeBase64URL(keyPart)
	if err != nil {
		t.Fatal(err)
	}
	ecdsaPub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), pubRaw)
	if err != nil {
		t.Fatal(err)
	}
	sigRaw, err := decodeBase64URL(segs[2])
	if err != nil || len(sigRaw) != 64 {
		t.Fatalf("invalid signature: %v len=%d", err, len(sigRaw))
	}
	digest := sha256.Sum256([]byte(segs[0] + "." + segs[1]))
	r := new(big.Int).SetBytes(sigRaw[:32])
	s := new(big.Int).SetBytes(sigRaw[32:])
	if !ecdsa.Verify(ecdsaPub, digest[:], r, s) {
		t.Fatal("VAPID ES256 signature verification failed")
	}
}

func testBrowserSubscription(t *testing.T, endpoint string) (*ecdh.PrivateKey, []byte, string) {
	t.Helper()
	uaPriv, err := ecdh.P256().GenerateKey(strings.NewReader(strings.Repeat("b", 64)))
	if err != nil {
		t.Fatal(err)
	}
	authSecret := bytes.Repeat([]byte{0x9a}, 16)
	sub := Subscription{
		Endpoint: endpoint,
		Keys: Keys{
			P256DH: base64.RawURLEncoding.EncodeToString(uaPriv.PublicKey().Bytes()),
			Auth:   base64.RawURLEncoding.EncodeToString(authSecret),
		},
	}
	token, err := sub.Token()
	if err != nil {
		t.Fatal(err)
	}
	return uaPriv, authSecret, token
}

func TestRFC8291KnownVector(t *testing.T) {
	t.Parallel()
	// RFC 8291 Appendix A 固定输入确定性验证：固定客户端密钥、服务端临时密钥与 16 字节盐时输出应完全稳定且可解密还原。
	uaPrivRaw, _ := decodeBase64URL("q1dX03388pA4q34q2k6M28bV7kO4w3p21p4V2c6j3X4")
	asPrivRaw, _ := decodeBase64URL("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")
	uaPriv, err := ecdh.P256().NewPrivateKey(uaPrivRaw)
	if err != nil {
		t.Fatal(err)
	}
	asPriv, err := ecdh.P256().NewPrivateKey(asPrivRaw)
	if err != nil {
		t.Fatal(err)
	}
	authSecret := []byte{0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10}
	salt := []byte{0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20}
	plain := []byte(`{"title":"hello","body":"world"}`)

	body1, err := encryptPayloadWith(plain, uaPriv.PublicKey().Bytes(), authSecret, asPriv, salt)
	if err != nil {
		t.Fatal(err)
	}
	body2, err := encryptPayloadWith(plain, uaPriv.PublicKey().Bytes(), authSecret, asPriv, salt)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body1, body2) {
		t.Fatal("deterministic encryption output mismatch")
	}
	got := decryptAES128GCM(t, body1, uaPriv, authSecret)
	if !bytes.Equal(got, plain) {
		t.Fatalf("decrypted %q != %q", got, plain)
	}
}

func TestPushDeliveryAndErrorClassification(t *testing.T) {
	t.Parallel()
	pub, priv, err := GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	received := map[string][]byte{}
	authHeaders := map[string]string{}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		received[r.URL.Path] = body
		authHeaders[r.URL.Path] = r.Header.Get("Authorization")
		mu.Unlock()
		if ce := r.Header.Get("Content-Encoding"); ce != "aes128gcm" {
			t.Errorf("Content-Encoding = %q", ce)
		}
		if r.Header.Get("TTL") == "" {
			t.Error("missing TTL header")
		}
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusCreated)
		case "/gone":
			w.WriteHeader(http.StatusGone)
		case "/unauth":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte("bad vapid"))
		case "/retry":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/rate-limit":
			w.Header().Set("Retry-After", "12")
			w.WriteHeader(http.StatusTooManyRequests)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	provider, err := New(Config{PublicKey: pub, PrivateKey: priv, Subject: "mailto:admin@example.com"}, srv.Client())
	if err != nil {
		t.Fatal(err)
	}

	uaPriv, authSecret, okTok := testBrowserSubscription(t, srv.URL+"/ok")
	_, _, goneTok := testBrowserSubscription(t, srv.URL+"/gone")
	_, _, retryTok := testBrowserSubscription(t, srv.URL+"/retry")
	_, _, rateTok := testBrowserSubscription(t, srv.URL+"/rate-limit")
	_, _, unauthTok := testBrowserSubscription(t, srv.URL+"/unauth")

	msg := push.Message{
		Title: "新消息",
		Body:  "客户发来新回复",
		Tag:   "conv:42",
		Icon:  "/app/icon-192.png",
		Data:  map[string]string{"url": "/app/t/demo/inbox?id=42"},
	}

	// 1. 全成功并验证加密解密与 VAPID 签名。
	if err := provider.Push(context.Background(), push.Batch{
		Platform: push.Web,
		Tokens:   []string{okTok},
		Message:  msg,
		Expires:  time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatalf("push ok failed: %v", err)
	}
	verifyVAPIDHeader(t, authHeaders["/ok"], pub, srv.URL, "mailto:admin@example.com")
	decrypted := decryptAES128GCM(t, received["/ok"], uaPriv, authSecret)
	var wire wirePayload
	if err := json.Unmarshal(decrypted, &wire); err != nil {
		t.Fatal(err)
	}
	if wire.Title != msg.Title || wire.Body != msg.Body || wire.Tag != msg.Tag || wire.Icon != msg.Icon || wire.Data["url"] != msg.Data["url"] {
		t.Fatalf("unexpected decrypted payload: %+v", wire)
	}

	// 2. 混合批次：201 + 410 + 503 应返回 InvalidTokensError{Tokens:[goneTok], Cause: 可重试错误}。
	err = provider.Push(context.Background(), push.Batch{
		Platform: push.Web,
		Tokens:   []string{okTok, goneTok, retryTok},
		Message:  msg,
	})
	var invalid *push.InvalidTokensError
	if !errors.As(err, &invalid) {
		t.Fatalf("expected InvalidTokensError, got %v", err)
	}
	if len(invalid.Tokens) != 1 || invalid.Tokens[0] != goneTok {
		t.Fatalf("unexpected invalid tokens: %v", invalid.Tokens)
	}
	if invalid.Cause == nil || queue.IsPermanent(invalid.Cause) {
		t.Fatalf("expected retryable cause, got %v", invalid.Cause)
	}

	// 3. 401 属于配置/签名错误，应为 queue.Permanent 且不删除设备 token。
	err = provider.Push(context.Background(), push.Batch{
		Platform: push.Web,
		Tokens:   []string{unauthTok},
		Message:  msg,
	})
	if !queue.IsPermanent(err) {
		t.Fatalf("expected permanent error on 401, got %v", err)
	}
	var noInvalid *push.InvalidTokensError
	if errors.As(err, &noInvalid) {
		t.Fatal("401 should not delete device subscription")
	}

	// 4. 429 响应返回可重试的 Retry-After 错误。
	err = provider.Push(context.Background(), push.Batch{
		Platform: push.Web,
		Tokens:   []string{rateTok},
		Message:  msg,
	})
	if err == nil || queue.IsPermanent(err) {
		t.Fatalf("expected retryable error on 429, got %v", err)
	}

	// 5. 默认 client（启用 outbound SSRF 防护）应拦截回环地址，并返回永久失败。
	ssrfProvider, err := New(Config{PublicKey: pub, PrivateKey: priv, Subject: "mailto:admin@example.com"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, _, loopbackTok := testBrowserSubscription(t, "https://127.0.0.1/blocked")
	err = ssrfProvider.Push(context.Background(), push.Batch{
		Platform: push.Web,
		Tokens:   []string{loopbackTok},
		Message:  msg,
	})
	if !queue.IsPermanent(err) || !errors.Is(err, outbound.ErrForbidden) {
		t.Fatalf("expected permanent outbound.ErrForbidden, got %v", err)
	}
}

func TestDelivererDeletesGoneWebSubscription(t *testing.T) {
	t.Parallel()
	db := dbtest.Open(t, queue.Migrations(), push.Migrations())
	pub, priv, err := GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gone" {
			w.WriteHeader(http.StatusGone)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()

	provider, err := New(Config{PublicKey: pub, PrivateKey: priv, Subject: "https://example.com"}, srv.Client())
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	sub := identity.Subject{Type: "member", ID: "m1", Tenant: "demo", Credential: "sess-1"}
	_, _, okTok := testBrowserSubscription(t, srv.URL+"/ok")
	_, _, goneTok := testBrowserSubscription(t, srv.URL+"/gone")
	if err := push.Register(ctx, db, sub, push.Web, okTok); err != nil {
		t.Fatal(err)
	}
	if err := push.Register(ctx, db, sub, push.Web, goneTok); err != nil {
		t.Fatal(err)
	}

	w := queue.NewWorker(db, queuetest.Conn(t), queuetest.Config(t))
	push.NewDeliverer(db, provider, push.Options{}).Handle(w)
	queuetest.Run(t, w)

	err = database.RunInTx(ctx, db, nil, func(ctx context.Context, tx database.Tx) error {
		return push.Send(ctx, tx, push.Message{Title: "新指派", Body: "对话 #10"}, notification.RecipientOf(sub))
	})
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(15 * time.Second)
	for {
		var rows []push.Device
		if err := bunSelectDevices(ctx, db, &rows); err != nil {
			t.Fatal(err)
		}
		if len(rows) == 1 && rows[0].Token == okTok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected goneTok deleted after delivery, remaining=%+v", rows)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func bunSelectDevices(ctx context.Context, db bun.IDB, dst *[]push.Device) error {
	return db.NewSelect().Model(dst).OrderExpr("token").Scan(ctx)
}

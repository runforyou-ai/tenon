package vector_test

import (
	"testing"

	"github.com/runforyou-ai/tenon/vector"
)

func TestOpenClient(t *testing.T) {
	t.Parallel()

	if _, err := vector.OpenClient(vector.Config{}); err == nil {
		t.Fatal("expected error for empty addr")
	}
	if _, err := vector.OpenClient(vector.Config{Addr: "127.0.0.1:abc"}); err == nil {
		t.Fatal("expected error for non-numeric port")
	}
	if _, err := vector.OpenClient(vector.Config{Addr: "127.0.0.1:6334", Prefix: "INVALID!"}); err == nil {
		t.Fatal("expected error for invalid prefix")
	}

	c1, err := vector.OpenClient(vector.Config{Addr: "127.0.0.1"})
	if err != nil {
		t.Fatalf("open client without port: %v", err)
	}
	_ = c1.Close()

	c2, err := vector.OpenClient(vector.Config{Addr: "127.0.0.1:6334", Prefix: "app_"})
	if err != nil {
		t.Fatalf("open client with port: %v", err)
	}
	_ = c2.Close()
}

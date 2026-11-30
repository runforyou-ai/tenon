package check

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckMigrations(t *testing.T) {
	t.Parallel()

	// 没有 migrations 目录时直接通过。
	if found, err := CheckMigrations(t.TempDir(), nil); err != nil || len(found) != 0 {
		t.Fatalf("absent dir: found=%v err=%v", found, err)
	}

	root := t.TempDir()
	dir := filepath.Join(root, "migrations")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	files := []string{
		"embed.go",
		"2026_11_17_123456_create_articles_table.sql",
		"2026_11_17_123456_duplicate_version.sql",
		"2026_11_17_000060_bad_second.sql",
		"2026_13_01_000000_bad_month.sql",
		"2026_11_17_123457_BadCase.sql",
		"0001_legacy.sql",
		"2026_11_17_240000_exempt_bad_hour.sql",
	}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("-- +goose Up\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	found, err := CheckMigrations(root, []string{"migrations/2026_11_17_240000_exempt_bad_hour.sql"})
	if err != nil {
		t.Fatal(err)
	}
	wantFiles := map[string]string{
		"migrations/0001_legacy.sql":                         "YYYY_MM_DD_HHMMSS",
		"migrations/2026_11_17_000060_bad_second.sql":        "invalid UTC timestamp",
		"migrations/2026_11_17_123456_duplicate_version.sql": "shares timestamp",
		"migrations/2026_11_17_123457_BadCase.sql":           "snake_case",
		"migrations/2026_13_01_000000_bad_month.sql":         "invalid UTC timestamp",
	}
	if len(found) != len(wantFiles) {
		t.Fatalf("got %d findings, want %d: %v", len(found), len(wantFiles), found)
	}
	for _, f := range found {
		if f.Check != "migrations" {
			t.Errorf("check=%q, want migrations", f.Check)
		}
		wantSub, ok := wantFiles[f.File]
		if !ok {
			t.Errorf("unexpected finding: %v", f)
			continue
		}
		if !strings.Contains(f.Message, wantSub) {
			t.Errorf("%s: message %q does not contain %q", f.File, f.Message, wantSub)
		}
	}
}

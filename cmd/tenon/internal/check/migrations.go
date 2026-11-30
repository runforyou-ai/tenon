package check

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"time"

	"github.com/cockroachdb/errors"
)

var (
	migrationFilePattern = regexp.MustCompile(`^(\d{4})_(\d{2})_(\d{2})_(\d{6})_(.+)\.sql$`)
	migrationNamePattern = regexp.MustCompile(`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`)
)

// CheckMigrations 检查 migrations/ 根目录中的 .sql 迁移文件名是否符合 YYYY_MM_DD_HHMMSS_<snake_case>.sql，
// 且年月日时分秒为合法的 UTC 时间、各迁移版本不重复。
func CheckMigrations(root string, exempt []string) ([]Finding, error) {
	dir := filepath.Join(root, "migrations")
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, errors.Wrap(err, "check migrations")
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && path.Ext(e.Name()) == ".sql" {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)

	var out []Finding
	seen := make(map[string]string, len(names))
	for _, name := range names {
		rel := "migrations/" + name
		if isExempt(rel, exempt) {
			continue
		}
		m := migrationFilePattern.FindStringSubmatch(name)
		if m == nil {
			out = append(out, Finding{
				Check:   "migrations",
				File:    rel,
				Message: fmt.Sprintf("migration %q must be named YYYY_MM_DD_HHMMSS_<snake_case>.sql, for example 2026_11_17_123456_create_articles_table.sql", name),
			})
			continue
		}
		ts := m[1] + m[2] + m[3] + m[4]
		if t, err := time.Parse("20060102150405", ts); err != nil || t.Year() < 1 {
			out = append(out, Finding{
				Check:   "migrations",
				File:    rel,
				Message: fmt.Sprintf("migration %q has invalid UTC timestamp %s_%s_%s_%s (expected YYYY_MM_DD_HHMMSS)", name, m[1], m[2], m[3], m[4]),
			})
			continue
		}
		if !migrationNamePattern.MatchString(m[5]) {
			out = append(out, Finding{
				Check:   "migrations",
				File:    rel,
				Message: fmt.Sprintf("migration %q name %q must be snake_case, for example create_articles_table", name, m[5]),
			})
			continue
		}
		if other, ok := seen[ts]; ok {
			out = append(out, Finding{
				Check:   "migrations",
				File:    rel,
				Message: fmt.Sprintf("migration %q shares timestamp %s_%s_%s_%s with %q", name, m[1], m[2], m[3], m[4], other),
			})
			continue
		}
		seen[ts] = name
	}
	return out, nil
}

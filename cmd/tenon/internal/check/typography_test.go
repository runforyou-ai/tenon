package check_test

import (
	"testing"

	"github.com/runforyou-ai/tenon/cmd/tenon/internal/check"
	"github.com/runforyou-ai/tenon/cmd/tenon/internal/project"
)

// TestCheckTypography 检查前端源码中硬编码的像素和数字字号，放行主题变量、弹性表达式、注释与 typography-ignore。
func TestCheckTypography(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFiles(t, root, map[string]string{
		"apps/web/src/styles.css": `/* font-size: 11px; 注释不算 */
.bad { font-size: 11px; }
.ok-var { font-size: var(--mantine-font-size-xs); }
.ok-clamp { font-size: clamp(24px, 2.4vw, 32px); }
.ok-max { font-size: max(16px, var(--mantine-font-size-md)); }
.ok-em { font-size: 0.95em; }
.ok-ignore { font-size: 20px; } /* typography-ignore */
`,
		"apps/web/src/item.tsx": `// fz={11} 注释不算
export function Item() {
  return (
    <div>
      <Text fz={11}>meta</Text>
      <Text fz="13px">sub</Text>
      <Text size="xs">ok</Text>
      <span style={{ fontSize: 12 }}>bad</span>
      <span style={{ fontSize: "14px" }}>bad</span>
      <span style={{ fontSize: "var(--mantine-font-size-sm)" }}>ok</span>
      <span style={{ fontSize: 20 }}>emoji</span> // typography-ignore
    </div>
  )
}
`,
		"apps/web/src/item.test.tsx": `const a = <Text fz={11} />`,
	})
	cfg := &project.Config{Frontends: []project.Frontend{{Name: "web", Dir: "apps/web"}}}
	found, err := check.CheckTypography(root, cfg, nil)
	if err != nil {
		t.Fatal(err)
	}
	type loc struct {
		file string
		line int
	}
	want := map[loc]bool{
		{"apps/web/src/styles.css", 2}: true,
		{"apps/web/src/item.tsx", 5}:   true,
		{"apps/web/src/item.tsx", 6}:   true,
		{"apps/web/src/item.tsx", 8}:   true,
		{"apps/web/src/item.tsx", 9}:   true,
	}
	if len(found) != len(want) {
		t.Fatalf("got %d findings: %+v", len(found), found)
	}
	for _, f := range found {
		if f.Check != "typography" || !want[loc{f.File, f.Line}] {
			t.Errorf("unexpected finding: %+v", f)
		}
	}
}

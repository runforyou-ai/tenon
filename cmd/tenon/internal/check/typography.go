package check

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/cockroachdb/errors"

	"github.com/runforyou-ai/tenon/cmd/tenon/internal/project"
)

// IgnoreTypography 写在一行的注释中时，CheckTypography 不检查这一行。
const IgnoreTypography = "typography-ignore"

// cssHardcodedFontSize 匹配 CSS 中直接写死的像素字号（如 font-size: 11px），放行 var()、em/rem、clamp()/max() 等弹性表达式。
var cssHardcodedFontSize = regexp.MustCompile(`(?i)\bfont-size\s*:\s*([0-9]+(?:\.[0-9]+)?px)\b`)

// tsHardcodedFz 匹配 TSX/TS 中直接写死的数字或像素字号（fz={11}、fz="11px"、fontSize: 11、fontSize: "11px"）。
var tsHardcodedFz = regexp.MustCompile(
	`\bfz\s*=\s*(?:\{\s*([0-9]+(?:\.[0-9]+)?)\s*\}|(?:\{\s*)?["']([0-9]+(?:\.[0-9]+)?px)["'](?:\s*\})?)|\bfontSize\s*:\s*(?:([0-9]+(?:\.[0-9]+)?)\b|["']([0-9]+(?:\.[0-9]+)?px)["'])`,
)

// CheckTypography 检查每个前端 src 目录中的 .ts、.tsx、.css 文件，找出写死的像素或数字字号：
// 字号应从 Mantine 主题标尺（size="xs"|"sm"|"md"、var(--mantine-font-size-*)）中取，随 --tn-font-scale 统一缩放。
// 生成的文件（*.gen.*）和测试（*.test.*）不检查。
func CheckTypography(root string, cfg *project.Config, exempt []string) ([]Finding, error) {
	return checkFrontends(root, cfg, exempt, ScanTypography)
}

// ScanTypography 检查目录 dir 中的 .ts、.tsx、.css 文件（规则同 CheckTypography），返回的 File 相对于 dir。目录不存在时返回空。
func ScanTypography(dir string) ([]Finding, error) {
	out, err := walkFrontendSrc(dir,
		func(name string) bool {
			return strings.HasSuffix(name, ".css") || strings.HasSuffix(name, ".ts") || strings.HasSuffix(name, ".tsx")
		},
		func(name, src string) []Finding { return scanTypographySource(src, !strings.HasSuffix(name, ".css")) },
	)
	return out, errors.Wrap(err, "check typography")
}

// scanTypographySource 检查源码 src 中注释以外的硬编码字号；isTS 为 true 时按 TS/TSX 规则扫描，为 false 时按 CSS 规则扫描。
func scanTypographySource(src string, isTS bool) []Finding {
	code, ignored := stripComments(src, IgnoreTypography, isTS)
	lines := strings.Split(code, "\n")
	original := strings.Split(src, "\n")
	var out []Finding
	for i, l := range lines {
		if ignored[i] {
			continue
		}
		if m := findHardcodedFontSize(l, isTS); m != "" {
			out = append(out, Finding{
				Check:   "typography",
				Line:    i + 1,
				Message: fmt.Sprintf("hard-coded font size %q: %s", m, strings.TrimSpace(original[i])),
			})
		}
	}
	return out
}

// findHardcodedFontSize 返回单行源码中第一个硬编码字号值，没有时返回空。
func findHardcodedFontSize(line string, isTS bool) string {
	if !isTS {
		if m := cssHardcodedFontSize.FindStringSubmatch(line); len(m) == 2 {
			return m[1]
		}
		return ""
	}
	if m := tsHardcodedFz.FindStringSubmatch(line); len(m) > 1 {
		for _, sub := range m[1:] {
			if sub != "" {
				return sub
			}
		}
	}
	return ""
}

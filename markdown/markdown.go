// Package markdown 提供基于 CommonMark 与 GFM 语法树的 Markdown 解析、纯文本提取、单行摘要与安全 HTML 渲染。
package markdown

import (
	"bytes"
	"net/url"
	"strconv"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
)

// engine 是启用 CommonMark 与 GFM 扩展且禁用原始 HTML 的共享解析渲染器。
var engine = goldmark.New(
	goldmark.WithExtensions(extension.GFM),
	goldmark.WithRendererOptions(html.WithHardWraps()),
)

// Parse 按 CommonMark 与 GFM 规则将 src 解析为 goldmark 抽象语法树。
func Parse(src []byte) ast.Node {
	return engine.Parser().Parse(text.NewReader(src))
}

// IsSafeURL 报告 raw 是否为允许输出的链接地址（相对路径/锚点，或 http/https/mailto/tel 与 extraSchemes 协议）。
func IsSafeURL(raw string, extraSchemes ...string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	if strings.HasPrefix(trimmed, "#") || (strings.HasPrefix(trimmed, "/") && !strings.HasPrefix(trimmed, "//")) {
		return true
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	if scheme == "" {
		return false
	}
	switch scheme {
	case "http", "https", "mailto", "tel":
		return true
	}
	for _, extra := range extraSchemes {
		if strings.ToLower(strings.TrimSpace(extra)) == scheme && scheme != "" {
			return true
		}
	}
	return false
}

// SafeHTML 将 Markdown src 渲染为安全 HTML：原始 HTML 标签自动忽略，不安全协议的链接退化为纯文本。
func SafeHTML(src string) (string, error) {
	if strings.TrimSpace(src) == "" {
		return "", nil
	}
	raw := []byte(src)
	doc := Parse(raw)
	sanitizeLinks(doc)
	var buf bytes.Buffer
	if err := engine.Renderer().Render(&buf, raw, doc); err != nil {
		return "", err
	}
	return strings.TrimSpace(buf.String()), nil
}

// sanitizeLinks 清除语法树中协议不安全的链接与图片目标地址，防止生成危险 href/src。
func sanitizeLinks(doc ast.Node) {
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch node := n.(type) {
		case *ast.Link:
			if !IsSafeURL(string(node.Destination)) {
				node.Destination = nil
			}
		case *ast.Image:
			if !IsSafeURL(string(node.Destination)) {
				node.Destination = nil
			}
		}
		return ast.WalkContinue, nil
	})
}

// PlainText 将 Markdown src 提取为干净、无语法符号噪声的多行纯文本，保留标题、列表、表格与代码块内容。
func PlainText(src string) string {
	if strings.TrimSpace(src) == "" {
		return ""
	}
	raw := []byte(src)
	doc := Parse(raw)
	var b plainBuilder
	b.writeNode(doc, raw)
	return b.result()
}

// Summary 将 Markdown src 压缩为单行空白规整的摘要文本，适合会话列表预览、引用片段与推送通知。
func Summary(src string) string {
	plain := PlainText(src)
	if plain == "" {
		return ""
	}
	return strings.Join(strings.Fields(plain), " ")
}

// plainBuilder 负责将 goldmark AST 顺序展开为多行可读纯文本。
type plainBuilder struct {
	sb strings.Builder
}

// result 返回折叠多余空行并修剪首尾空白后的纯文本结果。
func (b *plainBuilder) result() string {
	s := strings.ReplaceAll(b.sb.String(), "\r\n", "\n")
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	blank := false
	for _, line := range lines {
		trimmed := strings.TrimRight(line, " \t")
		if trimmed == "" {
			if len(out) > 0 && !blank {
				out = append(out, "")
				blank = true
			}
			continue
		}
		out = append(out, trimmed)
		blank = false
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

// ensureNewline 在当前缓冲区非空且末尾不是换行时写入换行符。
func (b *plainBuilder) ensureNewline() {
	if b.sb.Len() == 0 {
		return
	}
	s := b.sb.String()
	if !strings.HasSuffix(s, "\n") {
		b.sb.WriteByte('\n')
	}
}

// ensureBlankLine 在块级元素之间留出段落分隔。
func (b *plainBuilder) ensureBlankLine() {
	if b.sb.Len() == 0 {
		return
	}
	s := b.sb.String()
	if strings.HasSuffix(s, "\n\n") {
		return
	}
	if strings.HasSuffix(s, "\n") {
		b.sb.WriteByte('\n')
		return
	}
	b.sb.WriteString("\n\n")
}

// writeNode 递归遍历语法树节点并按块级/行内语义写入纯文本。
func (b *plainBuilder) writeNode(n ast.Node, src []byte) {
	switch node := n.(type) {
	case *ast.Document:
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			b.writeNode(c, src)
		}

	case *ast.Heading, *ast.Paragraph, *ast.TextBlock:
		if _, isTextBlock := node.(*ast.TextBlock); !isTextBlock {
			b.ensureBlankLine()
		}
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			b.writeNode(c, src)
		}
		b.ensureNewline()

	case *ast.Blockquote:
		b.ensureBlankLine()
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			b.writeNode(c, src)
		}
		b.ensureNewline()

	case *ast.List:
		b.ensureBlankLine()
		idx := node.Start
		if idx <= 0 {
			idx = 1
		}
		for item := node.FirstChild(); item != nil; item = item.NextSibling() {
			b.ensureNewline()
			if node.IsOrdered() {
				b.sb.WriteString(strconv.Itoa(idx))
				b.sb.WriteString(". ")
				idx++
			} else {
				b.sb.WriteString("- ")
			}
			for c := item.FirstChild(); c != nil; c = c.NextSibling() {
				if _, ok := c.(*ast.Paragraph); ok {
					for inline := c.FirstChild(); inline != nil; inline = inline.NextSibling() {
						b.writeNode(inline, src)
					}
					b.ensureNewline()
				} else {
					b.writeNode(c, src)
				}
			}
		}

	case *ast.FencedCodeBlock:
		b.ensureBlankLine()
		lines := node.Lines()
		for i := range lines.Len() {
			seg := lines.At(i)
			b.sb.Write(seg.Value(src))
		}
		b.ensureNewline()

	case *ast.CodeBlock:
		b.ensureBlankLine()
		lines := node.Lines()
		for i := range lines.Len() {
			seg := lines.At(i)
			b.sb.Write(seg.Value(src))
		}
		b.ensureNewline()

	case *east.Table:
		b.ensureBlankLine()
		for row := node.FirstChild(); row != nil; row = row.NextSibling() {
			b.ensureNewline()
			firstCell := true
			for cell := row.FirstChild(); cell != nil; cell = cell.NextSibling() {
				if !firstCell {
					b.sb.WriteString(" | ")
				}
				firstCell = false
				for c := cell.FirstChild(); c != nil; c = c.NextSibling() {
					b.writeNode(c, src)
				}
			}
			b.ensureNewline()
		}

	case *ast.ThematicBreak:
		b.ensureBlankLine()

	case *east.TaskCheckBox:
		if node.IsChecked {
			b.sb.WriteString("[x] ")
		} else {
			b.sb.WriteString("[ ] ")
		}

	case *ast.CodeSpan:
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			if t, ok := c.(*ast.Text); ok {
				b.sb.Write(t.Segment.Value(src))
			}
		}

	case *ast.Link:
		var label plainBuilder
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			label.writeNode(c, src)
		}
		textLabel := strings.TrimSpace(label.sb.String())
		dest := strings.TrimSpace(string(node.Destination))
		switch {
		case textLabel != "" && IsSafeURL(dest) && textLabel != dest && !strings.HasPrefix(dest, "#"):
			b.sb.WriteString(textLabel)
			b.sb.WriteString(" (")
			b.sb.WriteString(dest)
			b.sb.WriteByte(')')
		case textLabel != "":
			b.sb.WriteString(textLabel)
		case IsSafeURL(dest):
			b.sb.WriteString(dest)
		}

	case *ast.AutoLink:
		b.sb.Write(node.URL(src))

	case *ast.Image:
		var alt plainBuilder
		for c := node.FirstChild(); c != nil; c = c.NextSibling() {
			alt.writeNode(c, src)
		}
		if s := strings.TrimSpace(alt.sb.String()); s != "" {
			b.sb.WriteString(s)
		}

	case *ast.Text:
		b.sb.Write(node.Segment.Value(src))
		if node.HardLineBreak() || node.SoftLineBreak() {
			b.sb.WriteByte('\n')
		}

	case *ast.String:
		b.sb.Write(node.Value)

	case *ast.HTMLBlock, *ast.RawHTML:
		// 忽略原始 HTML 节点

	default:
		for c := n.FirstChild(); c != nil; c = c.NextSibling() {
			b.writeNode(c, src)
		}
	}
}

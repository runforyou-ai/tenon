package markdown_test

import (
	"strings"
	"testing"

	"github.com/runforyou-ai/tenon/markdown"
)

func TestPlainTextAndSummary(t *testing.T) {
	t.Parallel()

	src := strings.Join([]string{
		"## 退款进度说明",
		"",
		"您好，您的 **订单 #1024** 已经处理完成：",
		"",
		"- [x] 审核通过",
		"- [ ] 银行入账（预计 1-3 个工作日）",
		"",
		"详情见 [帮助中心](https://help.example.com/refund) 或直接访问 https://status.example.com。",
		"",
		"| 项目 | 金额 |",
		"| --- | --- |",
		"| 退款 | ¥99.00 |",
		"",
		"```json",
		`{"status":"ok"}`,
		"```",
	}, "\n")

	plain := markdown.PlainText(src)
	for _, want := range []string{
		"退款进度说明",
		"您好，您的 订单 #1024 已经处理完成：",
		"- [x] 审核通过",
		"- [ ] 银行入账（预计 1-3 个工作日）",
		"帮助中心 (https://help.example.com/refund)",
		"https://status.example.com",
		"项目 | 金额",
		"退款 | ¥99.00",
		`{"status":"ok"}`,
	} {
		if !strings.Contains(plain, want) {
			t.Errorf("PlainText 缺少预期片段 %q\n实际输出:\n%s", want, plain)
		}
	}
	for _, forbidden := range []string{"##", "**", "```"} {
		if strings.Contains(plain, forbidden) {
			t.Errorf("PlainText 不应保留 Markdown 语法符号 %q\n实际输出:\n%s", forbidden, plain)
		}
	}

	summary := markdown.Summary(src)
	if strings.Contains(summary, "\n") {
		t.Errorf("Summary 不应包含换行符: %q", summary)
	}
	if !strings.HasPrefix(summary, "退款进度说明 您好，您的 订单 #1024") {
		t.Errorf("Summary 开头不符合预期: %q", summary)
	}
}

func TestSafeHTMLAndIsSafeURL(t *testing.T) {
	t.Parallel()

	if !markdown.IsSafeURL("https://example.com/a?b=1") {
		t.Fatal("https 链接应允许")
	}
	if !markdown.IsSafeURL("tg://resolve?domain=test", "tg") {
		t.Fatal("显式放行的自定义协议应允许")
	}
	for _, bad := range []string{"javascript:alert(1)", "data:text/html,<script>", "vbscript:msgbox(1)", "//evil.com"} {
		if markdown.IsSafeURL(bad) {
			t.Errorf("不安全地址不应允许: %q", bad)
		}
	}

	html, err := markdown.SafeHTML("hello **world** <script>alert(1)</script> [click](javascript:alert(1)) [ok](https://example.com)")
	if err != nil {
		t.Fatalf("SafeHTML 返回错误: %v", err)
	}
	if strings.Contains(html, "<script>") || strings.Contains(html, "javascript:") {
		t.Errorf("SafeHTML 泄露了危险内容: %s", html)
	}
	if !strings.Contains(html, "<strong>world</strong>") || !strings.Contains(html, `href="https://example.com"`) {
		t.Errorf("SafeHTML 缺少正常渲染内容: %s", html)
	}
}

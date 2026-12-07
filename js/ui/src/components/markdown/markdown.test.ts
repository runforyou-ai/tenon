import { describe, expect, it } from "vitest"
import {
  createHighlightPlugin,
  hasMathSyntax,
  isTrustedRelativeImageUrl,
  normalizeMarkdownUrl,
  preprocessMathDelimiters,
  splitMarkdownBlocks,
} from "./utils"

describe("markdown 工具函数", () => {
  it("校验安全链接并屏蔽危险协议", () => {
    expect(normalizeMarkdownUrl("https://example.com/path?a=1")).toBe("https://example.com/path?a=1")
    expect(normalizeMarkdownUrl("mailto:hi@example.com")).toBe("mailto:hi@example.com")
    expect(normalizeMarkdownUrl("/api/files/1")).toBe("/api/files/1")
    expect(normalizeMarkdownUrl("#section-1")).toBe("#section-1")
    expect(normalizeMarkdownUrl("tg://resolve?domain=bot", ["tg"])).toBe("tg://resolve?domain=bot")

    expect(normalizeMarkdownUrl("javascript:alert(1)")).toBeUndefined()
    expect(normalizeMarkdownUrl("data:text/html,<script>")).toBeUndefined()
    expect(normalizeMarkdownUrl("//evil.com/a.png")).toBeUndefined()
    expect(normalizeMarkdownUrl("")).toBeUndefined()
  })

  it("默认仅放行站内相对路径图片", () => {
    expect(isTrustedRelativeImageUrl("/api/v1/files/123")).toBe(true)
    expect(isTrustedRelativeImageUrl("https://evil.com/pixel.gif")).toBe(false)
    expect(isTrustedRelativeImageUrl("//evil.com/pixel.gif")).toBe(false)
  })

  it("保护货币金额并规整 LaTeX 公式分隔符", () => {
    expect(preprocessMathDelimiters("价格从 $10 降到 $99.50")).toBe("价格从 \\$10 降到 \\$99.50")
    expect(preprocessMathDelimiters("行内 \\(a + b = c\\) 与块级 \\[E = mc^2\\]")).toBe(
      "行内 $a + b = c$ 与块级 $$\nE = mc^2\n$$",
    )
    expect(preprocessMathDelimiters("```js\nconst s = '\\(x\\)'\n```")).toBe("```js\nconst s = '\\(x\\)'\n```")
    expect(hasMathSyntax("$$x^2$$")).toBe(true)
    expect(hasMathSyntax("普通消息没有公式")).toBe(false)
  })

  it("按顶级块切分 Markdown 并保留参考链接整块解析", () => {
    const blocks = splitMarkdownBlocks("# 标题\n\n第一段\n\n```ts\nconst a = 1\n```\n\n第二段")
    expect(blocks.length).toBe(4)
    expect(blocks[0]).toContain("# 标题")
    expect(blocks[2]).toContain("const a = 1")

    const withRef = splitMarkdownBlocks("见 [文档][doc]\n\n[doc]: https://example.com")
    expect(withRef).toHaveLength(1)
  })

  it("在普通文本节点高亮搜索词且跳过代码块", () => {
    const plugin = createHighlightPlugin("refund")
    expect(plugin).toBeDefined()
    const tree = {
      type: "root" as const,
      children: [
        {
          type: "element" as const,
          tagName: "p",
          children: [{ type: "text" as const, value: "Your Refund is ready" }],
        },
        {
          type: "element" as const,
          tagName: "pre",
          children: [
            {
              type: "element" as const,
              tagName: "code",
              children: [{ type: "text" as const, value: "refund()" }],
            },
          ],
        },
      ],
    }
    plugin?.()(tree)
    const pChildren = tree.children[0].children
    expect(pChildren).toHaveLength(3)
    expect(pChildren[1]).toMatchObject({ type: "element", tagName: "mark" })
    const codeNode = tree.children[1].children[0]
    expect("children" in codeNode && codeNode.children).toHaveLength(1)
    if ("children" in codeNode) {
      expect(codeNode.children[0]).toMatchObject({ type: "text", value: "refund()" })
    }
  })
})

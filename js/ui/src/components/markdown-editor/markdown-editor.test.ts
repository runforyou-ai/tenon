import type { JSONContent } from "@tiptap/core"
import { describe, expect, it } from "vitest"
import { createHeadlessMarkdownManager, isMarkdownEmpty, normalizeMarkdownOutput, normalizeMarkdownUrl } from "./index"

function collectMarks(node: JSONContent, markType: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const mark of node.marks ?? []) {
    if (mark.type === markType) {
      out.push((mark.attrs ?? {}) as Record<string, unknown>)
    }
  }
  for (const child of node.content ?? []) {
    out.push(...collectMarks(child, markType))
  }
  return out
}

function collectNodes(node: JSONContent, nodeType: string): JSONContent[] {
  const out: JSONContent[] = []
  if (node.type === nodeType) {
    out.push(node)
  }
  for (const child of node.content ?? []) {
    out.push(...collectNodes(child, nodeType))
  }
  return out
}

describe("normalizeMarkdownUrl", () => {
  it("放行安全协议、锚点、站内相对路径与自定义协议", () => {
    expect(normalizeMarkdownUrl("https://example.com/docs?a=1")).toBe("https://example.com/docs?a=1")
    expect(normalizeMarkdownUrl("http://localhost:8081/app")).toBe("http://localhost:8081/app")
    expect(normalizeMarkdownUrl("mailto:support@example.com")).toBe("mailto:support@example.com")
    expect(normalizeMarkdownUrl("tel:+8613800138000")).toBe("tel:+8613800138000")
    expect(normalizeMarkdownUrl("#section-1")).toBe("#section-1")
    expect(normalizeMarkdownUrl("/files/kb/guide.png")).toBe("/files/kb/guide.png")
    expect(normalizeMarkdownUrl("tg://resolve?domain=tenon", ["tg"])).toBe("tg://resolve?domain=tenon")
  })

  it("拦截危险协议、协议相对地址与空白值", () => {
    expect(normalizeMarkdownUrl("")).toBeUndefined()
    expect(normalizeMarkdownUrl("   ")).toBeUndefined()
    expect(normalizeMarkdownUrl("//evil.example.com/pixel.png")).toBeUndefined()
    expect(normalizeMarkdownUrl("javascript:alert(1)")).toBeUndefined()
    expect(normalizeMarkdownUrl("JAVASCRIPT:alert(1)")).toBeUndefined()
    expect(normalizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined()
    expect(normalizeMarkdownUrl("vbscript:msgbox(1)")).toBeUndefined()
  })
})

describe("normalizeMarkdownOutput & isMarkdownEmpty", () => {
  it("规范化换行符、空白占位符与末尾空行", () => {
    expect(normalizeMarkdownOutput("")).toBe("")
    expect(normalizeMarkdownOutput("   \n\t  ")).toBe("")
    expect(normalizeMarkdownOutput("&nbsp;\n\u00a0\n")).toBe("")
    expect(isMarkdownEmpty("")).toBe(true)
    expect(isMarkdownEmpty("&nbsp;")).toBe(true)

    expect(normalizeMarkdownOutput("# 标题\r\n\r\n正文第一行\r\n\r\n  \n")).toBe("# 标题\n\n正文第一行")
    expect(isMarkdownEmpty("# 标题\n\n正文")).toBe(false)
  })
})

describe("createHeadlessMarkdownManager 双向解析与序列化", () => {
  const manager = createHeadlessMarkdownManager()

  it("装配的核心扩展支持常见 CommonMark 与 GFM 语法双向解析与序列化", () => {
    const source = [
      "# 一级标题",
      "",
      "#### 四级标题",
      "",
      "包含 **加粗**、`行内代码` 与 [文档](https://example.com/docs)。",
      "",
      "- 列表项",
      "  - 嵌套子项",
      "",
      "- [x] 已完成任务",
      "- [ ] 待处理任务",
      "",
      "> 引用说明",
      "",
      "```ts",
      "const count: number = 1",
      "```",
      "",
      "| 字段 | 说明 |",
      "| --- | --- |",
      "| id | 主键编号 |",
      "",
      "![示意图](/files/doc-1.png)",
    ].join("\n")

    const doc = manager.parse(source)
    const output = normalizeMarkdownOutput(manager.serialize(doc))
    const reparsed = manager.parse(output)

    expect(collectNodes(reparsed, "heading").map((h) => h.attrs?.level)).toEqual([1, 4])
    expect(collectMarks(reparsed, "link")).toEqual([{ href: "https://example.com/docs", title: null }])
    expect(collectNodes(reparsed, "taskItem").map((n) => n.attrs?.checked)).toEqual([true, false])
    expect(collectNodes(reparsed, "codeBlock").map((b) => b.attrs?.language)).toEqual(["ts"])
    expect(collectNodes(reparsed, "table").length).toBe(1)
    expect(collectNodes(reparsed, "image").map((img) => ({ src: img.attrs?.src, alt: img.attrs?.alt }))).toEqual([
      { src: "/files/doc-1.png", alt: "示意图" },
    ])
  })

  it("解析阶段剥离危险链接与危险图片地址", () => {
    const source = [
      "点此 [危险链接](javascript:alert(1)) 和 [安全链接](/kb/1)。",
      "",
      "![恶意图](javascript:alert(2))",
      "",
      "![Base64图](data:image/png;base64,AAAA)",
    ].join("\n")

    const doc = manager.parse(source)
    const links = collectMarks(doc, "link")
    expect(links).toEqual([{ href: "/kb/1", title: null }])

    const images = collectNodes(doc, "image")
    expect(images).toEqual([])

    const output = normalizeMarkdownOutput(manager.serialize(doc))
    expect(output).not.toContain("javascript:")
    expect(output).not.toContain("data:image/png")
    expect(output).toContain("危险链接")
  })
})

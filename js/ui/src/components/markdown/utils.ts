import { marked } from "marked"

/** HAST 节点最小结构，用于无额外依赖地遍历并改写文本高亮。 */
interface HastText {
  type: "text"
  value: string
}

interface HastElement {
  type: "element"
  tagName: string
  properties?: Record<string, unknown>
  children: HastNode[]
}

interface HastRoot {
  type: "root"
  children: HastNode[]
}

type HastNode = HastRoot | HastElement | HastText | { type: string; children?: HastNode[] }

/** normalizeMarkdownUrl 校验并规范化链接地址，放行站内相对路径/锚点与 http/https/mailto/tel 及自定义协议，拦截危险协议。 */
export function normalizeMarkdownUrl(
  raw: string | undefined,
  extraSchemes: readonly string[] = [],
): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith("#") || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) {
    return trimmed
  }
  const allowed = new Set([
    "http",
    "https",
    "mailto",
    "tel",
    ...extraSchemes.map((s) => s.trim().toLowerCase()).filter(Boolean),
  ])
  try {
    const parsed = new URL(trimmed)
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase()
    if (!allowed.has(scheme)) return undefined
    return parsed.href
  } catch {
    return undefined
  }
}

/** isTrustedRelativeImageUrl 默认仅放行同源站内相对路径图片，屏蔽第三方外链追踪像素。 */
export function isTrustedRelativeImageUrl(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//")
}

/**
 * preprocessMathDelimiters 在代码块之外将标准 LaTeX 分隔符 \(...\) / \[...\] 规整为 remark-math 语法，
 * 并保护紧跟数字的货币符号（如 $10、$99.50）不被误识别为行内公式。
 */
export function preprocessMathDelimiters(source: string): string {
  if (!source || (!source.includes("$") && !source.includes("\\(") && !source.includes("\\["))) {
    return source
  }
  // 将围栏代码块与行内代码拆分出来原样保留，只处理普通文本片段。
  const segments = source.split(/(\x60{3}[\s\S]*?\x60{3}|~~~[\s\S]*?~~~|\x60[^\x60\n]+\x60)/g)
  for (let i = 0; i < segments.length; i += 2) {
    let text = segments[i]
    if (!text) continue
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr: string) => `$$\n${expr.trim()}\n$$`)
    text = text.replace(/\\\((.+?)\\\)/g, (_, expr: string) => `$${expr.trim()}$`)
    // 保护常见货币金额（如 $10、$1,299.00），避免同一段出现两个价格时被夹成行内公式。
    text = text.replace(/(^|[^\\$])\$(\d[\d,]*(?:\.\d+)?)(?![+\-*/=^_\\a-zA-Z])/g, "$1\\$$$2")
    segments[i] = text
  }
  return segments.join("")
}

/** hasMathSyntax 报告文本中是否包含数学公式分隔符。 */
export function hasMathSyntax(source: string): boolean {
  return (
    source.includes("$$") || source.includes("\\(") || source.includes("\\[") || /(^|[^\\])\$[^$\n]+?\$/.test(source)
  )
}

/**
 * splitMarkdownBlocks 使用 marked 词法器将 Markdown 拆分为顶级块数组，供流式输出时按块做 React.memo 缓存。
 * 当文档包含参考式链接定义（[id]: url）或脚注定义（[^id]: ...）时保持整块渲染，确保跨块引用正确解析。
 */
export function splitMarkdownBlocks(source: string): string[] {
  if (!source) return []
  if (/^\s*\[[^\]]+\]:\s+\S/m.test(source)) {
    return [source]
  }
  const tokens = marked.lexer(source)
  const blocks: string[] = []
  let buffer = ""
  for (const token of tokens) {
    const raw = token.raw
    if (!raw) continue
    if (token.type === "space") {
      if (blocks.length > 0) {
        blocks[blocks.length - 1] += raw
      } else {
        buffer += raw
      }
      continue
    }
    blocks.push(buffer + raw)
    buffer = ""
  }
  if (buffer) {
    if (blocks.length > 0) {
      blocks[blocks.length - 1] += buffer
    } else {
      blocks.push(buffer)
    }
  }
  return blocks.length > 0 ? blocks : [source]
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function hasClass(el: HastElement, name: string): boolean {
  const cls = el.properties?.className
  if (Array.isArray(cls)) return cls.includes(name)
  if (typeof cls === "string") return cls.split(/\s+/).includes(name)
  return false
}

/**
 * createHighlightPlugin 返回一个 rehype 插件，在普通文本节点中高亮查询词 query，
 * 跳过代码块与数学公式节点以避免破坏语法结构。
 */
export function createHighlightPlugin(query?: string): (() => (tree: HastRoot) => void) | undefined {
  const raw = query?.trim()
  if (!raw) return undefined
  const terms = [...new Set(raw.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (terms.length === 0) return undefined
  const re = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi")
  const lower = new Set(terms.map((t) => t.toLowerCase()))

  const walk = (node: HastNode) => {
    if (node.type === "element") {
      const el = node as HastElement
      if (
        el.tagName === "pre" ||
        el.tagName === "code" ||
        el.tagName === "script" ||
        el.tagName === "style" ||
        hasClass(el, "math-inline") ||
        hasClass(el, "math-display")
      ) {
        return
      }
    }
    if (!("children" in node) || !Array.isArray(node.children)) return
    const next: HastNode[] = []
    for (const child of node.children) {
      if (child.type === "text") {
        const value = (child as HastText).value
        const parts = value.split(re)
        if (parts.length <= 1) {
          next.push(child)
          continue
        }
        for (const part of parts) {
          if (!part) continue
          if (lower.has(part.toLowerCase())) {
            next.push({
              type: "element",
              tagName: "mark",
              properties: { className: ["tn-md-mark"] },
              children: [{ type: "text", value: part }],
            })
          } else {
            next.push({ type: "text", value: part })
          }
        }
      } else {
        walk(child)
        next.push(child)
      }
    }
    node.children = next
  }

  return () => (tree: HastRoot) => {
    walk(tree)
  }
}

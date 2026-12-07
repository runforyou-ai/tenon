import { Anchor } from "@mantine/core"
import { Children, isValidElement, type MouseEvent, memo, type ReactNode, useMemo } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkBreaks from "remark-breaks"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import remend from "remend"
import { CodeBlock, MathContent, MermaidBlock } from "./extensions"
import {
  createHighlightPlugin,
  hasMathSyntax,
  isTrustedRelativeImageUrl,
  normalizeMarkdownUrl,
  preprocessMathDelimiters,
  splitMarkdownBlocks,
} from "./utils"

/** MarkdownContentProps 是流式与静态 Markdown 渲染组件的参数。 */
export interface MarkdownContentProps {
  /** 待渲染的 Markdown 源码。 */
  content: string
  /** 为 true 时开启流式未闭合语法修复与块级缓存优化，适合 AI 逐字输出场景。 */
  streaming?: boolean
  /** 文字字号标尺，与 Mantine 主题标尺一致，默认 "md"。 */
  size?: "sm" | "md"
  /** 视觉语气：default 为常规正文，inverted 用于品牌深色气泡底，dimmed 用于双语次级区。 */
  tone?: "default" | "inverted" | "dimmed"
  /** 可选搜索关键词，按空白拆词在普通文本 AST 节点中高亮显示。 */
  highlight?: string
  /** 额外放行的自定义链接协议列表（如 ["tg"]），http/https/mailto/tel 默认允许。 */
  allowedSchemes?: readonly string[]
  /** 判断图片地址是否允许直接内嵌加载；默认仅允许站内相对路径，其余外链图片降级为链接。 */
  allowImageUrl?: (url: string) => boolean
  /** 点击安全链接时的宿主回调；内部调用 event.preventDefault() 可接管打开方式。 */
  onLinkClick?: (url: string, event: MouseEvent<HTMLAnchorElement>) => void
  /** 附加容器类名。 */
  className?: string
}

/** extractPlainText 递归提取 React 子树中的纯文本内容，用于代码块与公式源码提取。 */
function extractPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractPlainText).join("")
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractPlainText(node.props.children)
  }
  return ""
}

interface MarkdownBlockProps {
  source: string
  streamingBlock: boolean
  size: "sm" | "md"
  tone: "default" | "inverted" | "dimmed"
  highlight?: string
  allowedSchemes?: readonly string[]
  allowImageUrl: (url: string) => boolean
  onLinkClick?: (url: string, event: MouseEvent<HTMLAnchorElement>) => void
}

/**
 * MarkdownBlock 渲染单个顶级 Markdown 块，通过 React.memo 保证流式输出期间历史已完成块不重复解析渲染。
 */
const MarkdownBlock = memo(function MarkdownBlock({
  source,
  streamingBlock,
  size,
  tone,
  highlight,
  allowedSchemes,
  allowImageUrl,
  onLinkClick,
}: MarkdownBlockProps): ReactNode {
  const withMath = hasMathSyntax(source)
  const normalized = useMemo(() => (withMath ? preprocessMathDelimiters(source) : source), [source, withMath])

  const remarkPlugins = useMemo(
    () => (withMath ? [remarkGfm, remarkBreaks, remarkMath] : [remarkGfm, remarkBreaks]),
    [withMath],
  )

  const rehypePlugins = useMemo(() => {
    const plugin = createHighlightPlugin(highlight)
    return plugin ? [plugin] : []
  }, [highlight])

  const components = useMemo<Components>(
    () => ({
      a({ href, children }) {
        const safeUrl = normalizeMarkdownUrl(href, allowedSchemes)
        if (!safeUrl) {
          return <span>{children}</span>
        }
        return (
          <Anchor
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            size={size}
            c={tone === "inverted" ? "inherit" : undefined}
            underline={tone === "inverted" ? "always" : "hover"}
            onClick={
              onLinkClick
                ? (e) => {
                    onLinkClick(safeUrl, e)
                  }
                : undefined
            }
          >
            {children}
          </Anchor>
        )
      },
      img({ src, alt }) {
        const safeUrl = normalizeMarkdownUrl(src, allowedSchemes)
        if (!safeUrl) {
          return alt ? <span>{alt}</span> : null
        }
        if (allowImageUrl(safeUrl)) {
          return <img src={safeUrl} alt={alt ?? ""} loading="lazy" className="tn-md-img" />
        }
        return (
          <Anchor
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            size={size}
            c={tone === "inverted" ? "inherit" : undefined}
            underline="always"
            onClick={
              onLinkClick
                ? (e) => {
                    onLinkClick(safeUrl, e)
                  }
                : undefined
            }
          >
            {alt || safeUrl}
          </Anchor>
        )
      },
      pre({ children }) {
        const child = Children.toArray(children)[0]
        if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
          const cls = child.props.className ?? ""
          const rawCode = extractPlainText(child.props.children).replace(/\n$/, "")
          if (cls.includes("math-display")) {
            return <MathContent expression={rawCode} display />
          }
          const langMatch = cls.match(/language-([^\s]+)/)
          const lang = langMatch?.[1]?.toLowerCase()
          if (lang === "mermaid") {
            return <MermaidBlock code={rawCode} streaming={streamingBlock} />
          }
          return <CodeBlock code={rawCode} language={lang} streaming={streamingBlock} />
        }
        return <pre className="tn-md-pre">{children}</pre>
      },
      code({ className, children }) {
        const cls = className ?? ""
        if (cls.includes("math-inline")) {
          return <MathContent expression={extractPlainText(children)} display={false} />
        }
        return <code className="tn-md-inline-code">{children}</code>
      },
      table({ children }) {
        return (
          <div className="tn-md-table-wrap">
            <table className="tn-md-table">{children}</table>
          </div>
        )
      },
      input({ type, checked, ...rest }) {
        if (type === "checkbox") {
          return <input type="checkbox" checked={Boolean(checked)} readOnly disabled className="tn-md-checkbox" />
        }
        return <input type={type} {...rest} />
      },
    }),
    [allowedSchemes, allowImageUrl, onLinkClick, size, streamingBlock, tone],
  )

  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={(url) => normalizeMarkdownUrl(url, allowedSchemes) ?? ""}
    >
      {normalized}
    </ReactMarkdown>
  )
})

/**
 * MarkdownContent 渲染 CommonMark + GFM Markdown，支持流式未闭合语法补全、块级缓存、
 * 按需懒加载代码高亮（Shiki）、数学公式（KaTeX）、图表（Mermaid）以及 AST 级搜索高亮与链接拦截。
 */
export const MarkdownContent = memo(function MarkdownContent({
  content,
  streaming = false,
  size = "md",
  tone = "default",
  highlight,
  allowedSchemes,
  allowImageUrl = isTrustedRelativeImageUrl,
  onLinkClick,
  className,
}: MarkdownContentProps): ReactNode {
  const prepared = useMemo(
    () => (streaming ? remend(content, { linkMode: "text-only" }) : content),
    [content, streaming],
  )
  const blocks = useMemo(() => splitMarkdownBlocks(prepared), [prepared])

  if (!prepared) return null

  const rootClass = className ? `tn-md tn-selectable ${className}` : "tn-md tn-selectable"

  return (
    <div className={rootClass} data-size={size} data-tone={tone} data-streaming={streaming || undefined}>
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1
        return (
          <MarkdownBlock
            // biome-ignore lint/suspicious/noArrayIndexKey: 顶级块按流式追加顺序增长，索引即稳定位置键
            key={index}
            source={block}
            streamingBlock={Boolean(streaming && isLast)}
            size={size}
            tone={tone}
            highlight={highlight}
            allowedSchemes={allowedSchemes}
            allowImageUrl={allowImageUrl}
            onLinkClick={onLinkClick}
          />
        )
      })}
    </div>
  )
})

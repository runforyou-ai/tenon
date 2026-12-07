import { ActionIcon, Group, Text, Tooltip, UnstyledButton, useComputedColorScheme } from "@mantine/core"
import { IconCheck, IconCopy } from "@tabler/icons-react"
import { type CSSProperties, type ReactNode, useEffect, useId, useState } from "react"
import { useText } from "../../i18n/i18n"
import { copyToClipboard } from "../../theme/context-menu/primitives"

/** 规范化常见语言别名到 Shiki 语言标识。 */
const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  rb: "ruby",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  "c#": "csharp",
  cs: "csharp",
  rs: "rust",
  kt: "kotlin",
  golang: "go",
  dockerfile: "docker",
  plaintext: "text",
  plain: "text",
  txt: "text",
}

interface HighlightToken {
  content: string
  style?: CSSProperties
}

let shikiPromise: Promise<typeof import("shiki") | null> | null = null
let katexPromise: Promise<typeof import("katex").default | null> | null = null
let mermaidPromise: Promise<typeof import("mermaid").default | null> | null = null
let mermaidThemeApplied: "default" | "dark" | null = null

function loadShiki() {
  if (!shikiPromise) {
    shikiPromise = import("shiki").catch(() => null)
  }
  return shikiPromise
}

function loadKatex() {
  if (!katexPromise) {
    katexPromise = Promise.all([import("katex"), import("katex/dist/katex.min.css")])
      .then(([mod]) => mod.default)
      .catch(() => null)
  }
  return katexPromise
}

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => mod.default).catch(() => null)
  }
  return mermaidPromise
}

/** CopyCodeButton 提供代码块与图表源码的一键复制反馈。 */
function CopyCodeButton({ value }: { value: string }): ReactNode {
  const t = useText()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  return (
    <Tooltip label={copied ? t("tenon.markdown.copied") : t("tenon.markdown.copy_code")} openDelay={200}>
      <ActionIcon
        size="xs"
        variant="subtle"
        color={copied ? "green" : "gray"}
        aria-label={copied ? t("tenon.markdown.copied") : t("tenon.markdown.copy_code")}
        onClick={(e) => {
          e.stopPropagation()
          void copyToClipboard(value).then(() => setCopied(true))
        }}
      >
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </ActionIcon>
    </Tooltip>
  )
}

/**
 * CodeBlock 渲染围栏代码块：展示语言标识与复制按钮，并在块非流式增长时按需懒加载 Shiki 语法高亮。
 * 语法高亮直接输出 React span 节点而非原始 HTML 字符串，同时随亮/暗色模式自动切换配色。
 */
export function CodeBlock({
  code,
  language,
  streaming,
}: {
  code: string
  language?: string
  streaming?: boolean
}): ReactNode {
  const colorScheme = useComputedColorScheme("light")
  const [lines, setLines] = useState<HighlightToken[][] | null>(null)
  const rawLang = language?.trim().toLowerCase() ?? ""
  const resolvedLang = LANG_ALIASES[rawLang] ?? rawLang

  useEffect(() => {
    if (streaming || !resolvedLang || resolvedLang === "text") {
      setLines(null)
      return
    }
    let cancelled = false
    void loadShiki().then(async (shiki) => {
      if (!shiki || cancelled) return
      const supported = resolvedLang in shiki.bundledLanguages
      if (!supported) {
        if (!cancelled) setLines(null)
        return
      }
      try {
        const result = await shiki.codeToTokens(code, {
          lang: resolvedLang as import("shiki").BundledLanguage,
          theme: colorScheme === "dark" ? "github-dark" : "github-light",
        })
        if (cancelled) return
        setLines(
          result.tokens.map((line) =>
            line.map((tok) => ({
              content: tok.content,
              style: tok.color ? { color: tok.color } : undefined,
            })),
          ),
        )
      } catch {
        if (!cancelled) setLines(null)
      }
    })
    return () => {
      cancelled = true
    }
  }, [code, resolvedLang, colorScheme, streaming])

  return (
    <div className="tn-md-codeblock">
      <div className="tn-md-codeblock-head">
        <Text span size="xs" c="dimmed" ff="monospace" className="tn-md-codeblock-lang">
          {rawLang || "text"}
        </Text>
        <CopyCodeButton value={code} />
      </div>
      <pre className="tn-md-pre">
        <code className="tn-md-code">
          {lines
            ? lines.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 代码行序号固定
                <span key={i} className="tn-md-code-line">
                  {line.length > 0
                    ? line.map((tok, j) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 单行内语法 token 顺序固定
                        <span key={j} style={tok.style}>
                          {tok.content}
                        </span>
                      ))
                    : "\n"}
                  {i < lines.length - 1 ? "\n" : ""}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  )
}

/**
 * MermaidBlock 按需懒加载 Mermaid 渲染流程图、时序图等 SVG 图表；
 * 流式输出期间暂显源码避免半截语法反复报错，渲染失败时自动降级展示源码并允许用户切换视图。
 */
export function MermaidBlock({ code, streaming }: { code: string; streaming?: boolean }): ReactNode {
  const t = useText()
  const colorScheme = useComputedColorScheme("light")
  const uid = useId().replace(/:/g, "_")
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [showSource, setShowSource] = useState(false)

  useEffect(() => {
    if (streaming || !code.trim()) {
      setSvg(null)
      setFailed(false)
      return
    }
    let cancelled = false
    void loadMermaid().then(async (mermaid) => {
      if (!mermaid || cancelled) {
        if (!cancelled) setFailed(true)
        return
      }
      try {
        const theme = colorScheme === "dark" ? "dark" : "default"
        if (mermaidThemeApplied !== theme) {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme,
            suppressErrorRendering: true,
          })
          mermaidThemeApplied = theme
        }
        const renderId = `tn_mermaid_${uid}_${Date.now()}`
        const res = await mermaid.render(renderId, code)
        if (!cancelled) {
          setSvg(res.svg)
          setFailed(false)
        }
      } catch {
        if (!cancelled) {
          setSvg(null)
          setFailed(true)
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [code, colorScheme, streaming, uid])

  const showingDiagram = Boolean(svg) && !showSource && !streaming

  return (
    <div className="tn-md-codeblock tn-md-mermaid">
      <div className="tn-md-codeblock-head">
        <Text span size="xs" c="dimmed" ff="monospace" className="tn-md-codeblock-lang">
          mermaid
        </Text>
        <Group gap={6} wrap="nowrap">
          {svg && !streaming && (
            <UnstyledButton
              type="button"
              className="tn-md-toggle-btn"
              onClick={(e) => {
                e.stopPropagation()
                setShowSource((v) => !v)
              }}
            >
              {showSource ? t("tenon.markdown.diagram_view") : t("tenon.markdown.source_view")}
            </UnstyledButton>
          )}
          <CopyCodeButton value={code} />
        </Group>
      </div>
      {showingDiagram && svg ? (
        // Mermaid 在 securityLevel: "strict" 下产出沙箱化 SVG。
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Mermaid strict 模式生成的受控 SVG
        <div className="tn-md-mermaid-body" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="tn-md-mermaid-source">
          {failed && !streaming && (
            <Text size="xs" c="dimmed" px="xs" pt={6}>
              {t("tenon.markdown.diagram_error")}
            </Text>
          )}
          <pre className="tn-md-pre">
            <code className="tn-md-code">{code}</code>
          </pre>
        </div>
      )}
    </div>
  )
}

/**
 * MathContent 按需懒加载 KaTeX 与其样式表，将行内或块级 LaTeX 公式渲染为数学排版节点；
 * 未加载完成或依赖不可用时回退展示原始公式文本。
 */
export function MathContent({ expression, display }: { expression: string; display: boolean }): ReactNode {
  const [html, setHtml] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadKatex().then((katex) => {
      if (!katex || cancelled) return
      try {
        const rendered = katex.renderToString(expression, {
          displayMode: display,
          throwOnError: false,
          strict: false,
          trust: false,
        })
        if (!cancelled) setHtml(rendered)
      } catch {
        if (!cancelled) setHtml(null)
      }
    })
    return () => {
      cancelled = true
    }
  }, [expression, display])

  if (!html) {
    return display ? (
      <div className="tn-md-math-block">
        <code className="tn-md-inline-code">{expression}</code>
      </div>
    ) : (
      <code className="tn-md-inline-code">{expression}</code>
    )
  }

  return display ? (
    // KaTeX trust: false 禁止原始 HTML 与不安全宏，仅产出受控数学排版标记。
    // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX trust:false 产出的安全公式 HTML
    <div className="tn-md-math-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX trust:false 产出的安全公式 HTML
    <span className="tn-md-math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  )
}

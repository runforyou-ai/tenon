import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const uiSrcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const baseCss = readFileSync(resolve(uiSrcDir, "base.css"), "utf8")
const stylesCss = readFileSync(resolve(uiSrcDir, "styles.css"), "utf8")

const CORE_SELECTORS = [
  ".tn-site",
  ".tn-site-header",
  ".tn-site-header-inner",
  ".tn-site-brand",
  ".tn-site-nav",
  ".tn-site-main",
  ".tn-site-footer",
  ".tn-docs",
  ".tn-prose",
  ".tn-auth",
  ".tn-auth-split",
  ".tn-error",
  ".tn-avatar",
  ".tn-page-header",
  ".tn-table-card",
  ".tn-dl",
  ".tn-stat-card",
  ".tn-metric-strip",
  ".tn-status-dot-mark",
  ".tn-loading-stage",
  ".tn-loading-overlay",
  ".tn-infinite-sentinel",
  ".tn-brand",
]

const HEAVY_CSS_IMPORTS = ["@mantine/notifications", "@mantine/spotlight", "@mantine/dates", "mantine-datatable"]

describe("base.css 与 @tenon/ui/core 样式完整性", () => {
  it("base.css 仅引入 Mantine 核心样式，不含重型可选依赖样式", () => {
    expect(baseCss).toContain('@import "@mantine/core/styles.css";')
    for (const pkg of HEAVY_CSS_IMPORTS) {
      expect(baseCss).not.toContain(pkg)
    }
  })

  it("@tenon/ui/core 关键布局与基础组件选择器均定义在 base.css 中", () => {
    for (const selector of CORE_SELECTORS) {
      expect(baseCss, `base.css 缺少 ${selector}`).toContain(selector)
    }
  })

  it("已下沉到 base.css 的选择器不在 styles.css 中重复定义", () => {
    for (const selector of CORE_SELECTORS) {
      const pattern = new RegExp(`^${selector.replace(".", "\\.")}(?=[\\s.,:[{])`, "m")
      expect(stylesCss, `styles.css 重复定义了 ${selector}`).not.toMatch(pattern)
    }
  })

  it("弹出层与下拉菜单在 base.css 中限制最大宽度不超过视口", () => {
    expect(baseCss).toContain(".mantine-Popover-dropdown")
    expect(baseCss).toContain(".mantine-Menu-dropdown")
    expect(baseCss).toContain("max-width: calc(100vw - 16px);")
  })

  it("按钮按下态在 base.css 中使用独立 translate 属性并在禁用态关闭", () => {
    expect(baseCss).toContain(".tn-active:active:not(:disabled, [data-disabled], [data-loading])")
    expect(baseCss).toContain("translate: 0 calc(0.0625rem * var(--mantine-scale));")
    expect(baseCss).toContain("fieldset:disabled .tn-active:active")
  })

  it("页头、default 标签页与分段切换使用统一的高度和间距令牌", () => {
    expect(baseCss).toContain("min-height: var(--tn-control-height, 36px);")
    expect(baseCss).toContain('.mantine-Tabs-root[data-variant="default"][data-orientation="horizontal"]')
    expect(baseCss).toContain("--tabs-list-gap: 20px;")
    expect(baseCss).toContain("min-height: 38px;")
    expect(baseCss).toContain("padding-inline: 2px;")
    expect(baseCss).toContain(
      '.mantine-Tabs-root[data-variant="default"] .mantine-Tabs-tabSection[data-position="right"]',
    )
    expect(baseCss).toContain("margin-inline-start: 6px;")
    expect(baseCss).toContain("--sc-height: var(--tn-control-height, 36px);")
  })

  it(".tn-avatar 使用 flex 居中布局以消除内部行内基线留白", () => {
    const match = baseCss.match(/\.tn-avatar\s*\{[^}]*\}/)
    expect(match?.[0]).toContain("display: flex;")
    expect(match?.[0]).toContain("align-items: center;")
    expect(match?.[0]).toContain("justify-content: center;")
  })

  it("五级表面语义变量在 base.css 中声明并接入输入框、浮层与工作区壳层", () => {
    expect(baseCss).toContain("--tn-shell:")
    expect(baseCss).toContain("--tn-secondary:")
    expect(baseCss).toContain("--tn-surface-elevated:")
    expect(baseCss).toContain('[data-mantine-color-scheme="light"] .mantine-Input-wrapper[data-variant="default"]')
    expect(baseCss).toContain("--input-bg: var(--tn-surface-elevated);")
    expect(baseCss).toContain("--input-bd: var(--tn-input-filled-bd, transparent);")
    expect(baseCss).toContain("background-color: var(--tn-surface-elevated);")
    expect(stylesCss).toContain("background: var(--tn-shell);")
    expect(stylesCss).toContain("background: var(--tn-secondary);")
  })

  it("暗色模式边框与悬停使用前景半透明叠层，不与抬升面撞色", () => {
    const darkBlock = baseCss.match(/\[data-mantine-color-scheme="dark"\]\s*\{[^}]*\}/)?.[0] ?? ""
    expect(darkBlock).toContain("--tn-border: color-mix(in srgb, var(--tn-text) 9%, transparent);")
    expect(darkBlock).toContain("--tn-hover: color-mix(in srgb, var(--tn-text) 5%, transparent);")
    expect(darkBlock).toContain("--tn-hover-strong: color-mix(in srgb, var(--tn-text) 9%, transparent);")
  })

  it("InputWrapper 内部标签、控件、说明与错误间距由 --tn-input-gap 统一控制并在紧凑密度收敛", () => {
    expect(baseCss).toContain("--tn-input-gap: 6px;")
    expect(baseCss).toContain(".mantine-InputWrapper-root > .mantine-InputWrapper-label:not(:last-child)")
    expect(baseCss).toContain("display: block;")
    expect(baseCss).toContain("width: fit-content;")
    expect(baseCss).toContain("margin-bottom: var(--tn-input-gap, 6px);")

    const wrapperMarginRule = baseCss.match(/\.mantine-InputWrapper-root\s+\.mantine-Input-wrapper\s*\{[^}]*\}/)?.[0]
    expect(wrapperMarginRule).toContain("margin-top: 0;")
    expect(wrapperMarginRule).toContain("margin-bottom: 0;")

    expect(baseCss).toContain(".mantine-InputWrapper-root > .mantine-SegmentedControl-root")
    expect(baseCss).toContain("vertical-align: top;")
    expect(baseCss).toContain(".mantine-InputWrapper-description")
    expect(baseCss).toContain(".mantine-InputWrapper-error")
    expect(baseCss).toContain(".mantine-InputWrapper-success")
    expect(baseCss).toContain("margin-top: var(--tn-input-gap, 6px);")

    const denseBlock = stylesCss.match(/\[data-tn-density="dense"\]\s*\{[\s\S]*?--tn-input-gap:\s*4px;/)
    const inspectorBlock = stylesCss.match(/\[data-tn-density="inspector"\]\s*\{[\s\S]*?--tn-input-gap:\s*4px;/)
    expect(denseBlock).not.toBeNull()
    expect(inspectorBlock).not.toBeNull()
  })
})

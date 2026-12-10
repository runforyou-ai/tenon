import { MantineProvider } from "@mantine/core"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { UIProvider } from "../theme/provider"
import { SearchInput } from "./search-input"

function render(node: ReactNode): string {
  return renderToStaticMarkup(<UIProvider env="test">{node}</UIProvider>)
}

describe("SearchInput", () => {
  it("默认使用 filled 变体并内置搜索图标，空值时不渲染清除按钮", () => {
    const html = render(<SearchInput value="" onChange={() => {}} placeholder="搜索联系人" />)
    expect(html).toContain('data-variant="filled"')
    expect(html).toContain('placeholder="搜索联系人"')
    expect(html).toContain("tabler-icon-search")
    expect(html).not.toContain('aria-label="清除搜索"')
  })

  it("有值时在右侧渲染内置清除按钮，支持自定义无障碍文案与变体", () => {
    const html = render(
      <SearchInput value="alice" onChange={() => {}} variant="default" clearLabel="清空关键词" debounce={250} />,
    )
    expect(html).toContain('data-variant="default"')
    expect(html).toContain('value="alice"')
    expect(html).toContain('aria-label="清空关键词"')
  })

  it("禁用或只读时不显示清除按钮", () => {
    const disabledHtml = renderToStaticMarkup(
      <MantineProvider>
        <SearchInput value="alice" onChange={() => {}} disabled />
      </MantineProvider>,
    )
    expect(disabledHtml).not.toContain("mantine-CloseButton-root")

    const readOnlyHtml = renderToStaticMarkup(
      <MantineProvider>
        <SearchInput value="alice" onChange={() => {}} readOnly />
      </MantineProvider>,
    )
    expect(readOnlyHtml).not.toContain("mantine-CloseButton-root")
  })
})

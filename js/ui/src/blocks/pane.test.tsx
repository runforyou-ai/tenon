import { MantineProvider } from "@mantine/core"
import { createRef, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { NavControlProvider } from "../app/layout"
import { InfiniteSentinel } from "../components/infinite-scroll"
import { AsidePane, PaneBody, PaneHeader } from "./pane"

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MantineProvider>{node}</MantineProvider>)
}

describe("PaneBody", () => {
  it("未传 loading 时直接渲染滚动区，传入 loading 时使用视口定位壳和磨砂覆层", () => {
    const plain = render(<PaneBody>正文</PaneBody>)
    expect(plain).not.toContain("tn-pane-body-shell")
    expect(plain).not.toContain("tn-loading-overlay")

    const busy = render(<PaneBody loading>正文</PaneBody>)
    expect(busy).toContain("tn-pane-body-shell")
    expect(busy).toContain('data-loading-active="true"')
    expect(busy).toContain('aria-busy="true"')
    expect(busy).toContain("mantine-Loader-root")
  })

  it("支持传入 ref 与 resetScrollKey 并配合 InfiniteSentinel 正常渲染", () => {
    const ref = createRef<HTMLDivElement>()
    const html = render(
      <PaneBody ref={ref} resetScrollKey="all:open">
        <div>列表</div>
        <InfiniteSentinel
          query={{ hasNextPage: true, isFetchingNextPage: false, isFetchNextPageError: false, fetchNextPage: () => {} }}
        />
      </PaneBody>,
    )
    expect(html).toContain("tn-pane-body")
    expect(html).toContain("列表")
    expect(html).toContain("tn-infinite-sentinel")
  })
})

describe("AsidePane", () => {
  it("关闭时不渲染子内容", () => {
    const closed = render(
      <AsidePane opened={false} onClose={() => {}}>
        <div>详情内容</div>
      </AsidePane>,
    )
    expect(closed).not.toContain("详情内容")
  })
})

describe("PaneHeader", () => {
  it("showNavToggle 为 toggle 时在展开与收起两种状态均渲染切换按钮", () => {
    const noop = () => {}
    const collapsed = render(
      <NavControlProvider
        value={{
          hasNav: true,
          open: false,
          compact: false,
          mode: "desktop",
          mobile: false,
          mobileNavVisible: false,
          openNav: noop,
          closeNav: noop,
          toggleNav: noop,
        }}
      >
        <PaneHeader title="消息" showNavToggle="toggle" />
      </NavControlProvider>,
    )
    const expanded = render(
      <NavControlProvider
        value={{
          hasNav: true,
          open: true,
          compact: false,
          mode: "desktop",
          mobile: false,
          mobileNavVisible: false,
          openNav: noop,
          closeNav: noop,
          toggleNav: noop,
        }}
      >
        <PaneHeader title="消息" showNavToggle="toggle" />
      </NavControlProvider>,
    )
    expect(collapsed).toContain("tabler-icon-layout-sidebar-left-expand")
    expect(expanded).toContain("tabler-icon-layout-sidebar-left-collapse")
  })
})

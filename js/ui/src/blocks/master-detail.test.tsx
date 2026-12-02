import { MantineProvider } from "@mantine/core"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { NavControlProvider } from "../app/layout"
import { MasterDetail } from "./master-detail"

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MantineProvider>{node}</MantineProvider>)
}

describe("MasterDetail", () => {
  it("桌面端并排渲染主栏与详情栏", () => {
    const html = render(
      <MasterDetail
        hasDetail={false}
        compactQuery={false}
        master={<div>master-list</div>}
        detail={<div>detail-pane</div>}
      />,
    )
    expect(html).toContain("tn-master-detail")
    expect(html).toContain("master-list")
    expect(html).toContain("detail-pane")
    expect(html).toContain("tn-pane-resize-handle")
    expect(html).not.toContain('data-compact="true"')
  })

  it("在窄屏 NavControl 下按 hasDetail 切换单栏详情展示", () => {
    const noop = () => {}
    const listOnly = render(
      <NavControlProvider
        value={{
          hasNav: true,
          open: false,
          compact: true,
          mode: "mobile",
          mobile: true,
          mobileNavVisible: true,
          openNav: noop,
          closeNav: noop,
          toggleNav: noop,
        }}
      >
        <MasterDetail hasDetail={false} master={<div>master-list</div>} detail={<div>detail-pane</div>} />
      </NavControlProvider>,
    )
    expect(listOnly).toContain('data-compact="true"')
    expect(listOnly).toContain("master-list")
    expect(listOnly).not.toContain("detail-pane")

    const withDetail = render(
      <NavControlProvider
        value={{
          hasNav: true,
          open: false,
          compact: true,
          mode: "mobile",
          mobile: true,
          mobileNavVisible: false,
          openNav: noop,
          closeNav: noop,
          toggleNav: noop,
        }}
      >
        <MasterDetail hasDetail master={<div>master-list</div>} detail={<div>detail-pane</div>} />
      </NavControlProvider>,
    )
    expect(withDetail).toContain('data-detail="true"')
    expect(withDetail).toContain("detail-pane")
  })
})

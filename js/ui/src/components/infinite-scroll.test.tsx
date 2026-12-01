import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { MantineProvider } from "@mantine/core"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_INFINITE_ROOT_MARGIN,
  formatRootMargin,
  type InfinitePageQuery,
  InfiniteSentinel,
  isSentinelWithinMargin,
  parseBottomMarginPx,
  ScrollContainerProvider,
  shouldTriggerLoadMore,
} from "./infinite-scroll"

const baseCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../base.css"), "utf8")

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MantineProvider>{node}</MantineProvider>)
}

function makeQuery(overrides: Partial<InfinitePageQuery> = {}): InfinitePageQuery {
  return {
    hasNextPage: true,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: () => {},
    ...overrides,
  }
}

describe("formatRootMargin", () => {
  it("默认返回 80px 底部预留边距", () => {
    expect(formatRootMargin()).toBe(`0px 0px ${DEFAULT_INFINITE_ROOT_MARGIN}px 0px`)
  })

  it("将数字规范化为底部 px 边距并把负数归零", () => {
    expect(formatRootMargin(120)).toBe("0px 0px 120px 0px")
    expect(formatRootMargin(150.6)).toBe("0px 0px 151px 0px")
    expect(formatRootMargin(-20)).toBe("0px 0px 0px 0px")
  })

  it("原样保留自定义 CSS margin 字符串", () => {
    expect(formatRootMargin("10px 0px 300px 0px")).toBe("10px 0px 300px 0px")
  })
})

describe("parseBottomMarginPx", () => {
  it("支持默认、数字及 1 到 4 段 CSS margin 语法", () => {
    expect(parseBottomMarginPx()).toBe(80)
    expect(parseBottomMarginPx(180)).toBe(180)
    expect(parseBottomMarginPx(-10)).toBe(0)
    expect(parseBottomMarginPx("100px")).toBe(100)
    expect(parseBottomMarginPx("120px 16px")).toBe(120)
    expect(parseBottomMarginPx("0px 10px 200px")).toBe(200)
    expect(parseBottomMarginPx("10px 20px 260px 30px")).toBe(260)
    expect(parseBottomMarginPx("0px 0px 0 0px")).toBe(0)
    expect(parseBottomMarginPx("10px 0px 2rem 0px")).toBe(0)
  })
})

describe("shouldTriggerLoadMore", () => {
  it("仅在相交、有下一页、未在加载且未禁用时返回 true", () => {
    expect(
      shouldTriggerLoadMore({ intersecting: true, hasNextPage: true, isFetchingNextPage: false, disabled: false }),
    ).toBe(true)
    expect(
      shouldTriggerLoadMore({ intersecting: false, hasNextPage: true, isFetchingNextPage: false, disabled: false }),
    ).toBe(false)
    expect(
      shouldTriggerLoadMore({ intersecting: true, hasNextPage: false, isFetchingNextPage: false, disabled: false }),
    ).toBe(false)
    expect(
      shouldTriggerLoadMore({ intersecting: true, hasNextPage: true, isFetchingNextPage: true, disabled: false }),
    ).toBe(false)
    expect(
      shouldTriggerLoadMore({ intersecting: true, hasNextPage: true, isFetchingNextPage: false, disabled: true }),
    ).toBe(false)
  })
})

describe("isSentinelWithinMargin", () => {
  const root = { top: 150, bottom: 1170, height: 1020 }

  it("远在容器底部之外时返回 false，进入预加载边距时返回 true", () => {
    expect(isSentinelWithinMargin({ top: 1800, bottom: 1801, width: 320, height: 1 }, root, 480)).toBe(false)
    expect(isSentinelWithinMargin({ top: 1650, bottom: 1651, width: 320, height: 1 }, root, 480)).toBe(true)
  })

  it("在亚像素贴底误差场景下仍判定为可触发", () => {
    expect(isSentinelWithinMargin({ top: 1170.5, bottom: 1171.5, width: 320, height: 1 }, root, 480)).toBe(true)
  })

  it("容器隐藏或哨兵未完成布局或已滚出容器上方时返回 false", () => {
    expect(
      isSentinelWithinMargin({ top: 0, bottom: 1, width: 320, height: 1 }, { top: 0, bottom: 0, height: 0 }, 480),
    ).toBe(false)
    expect(isSentinelWithinMargin({ top: 200, bottom: 200, width: 0, height: 0 }, root, 480)).toBe(false)
    expect(isSentinelWithinMargin({ top: 100, bottom: 120, width: 320, height: 20 }, root, 480)).toBe(false)
  })
})

describe("InfiniteSentinel", () => {
  it("有下一页时默认渲染固定高度的显式加载行", () => {
    const html = render(<InfiniteSentinel query={makeQuery()} />)
    expect(html).toContain("tn-infinite-sentinel")
    expect(html).toContain("tn-infinite-sentinel-row")
    expect(html).toContain("mantine-Loader-root")
    expect(html).toContain("加载中…")
    expect(html).not.toContain('aria-hidden="true"')
    expect(html).not.toContain("重试")

    const custom = render(<InfiniteSentinel query={makeQuery()} loadingLabel="正在加载更多" />)
    expect(custom).toContain("正在加载更多")
  })

  it("没有下一页或已暂停且未在加载时保持空哨兵并隐藏可访问性", () => {
    const noMore = render(<InfiniteSentinel query={makeQuery({ hasNextPage: false })} />)
    expect(noMore).toContain("tn-infinite-sentinel")
    expect(noMore).toContain('aria-hidden="true"')
    expect(noMore).not.toContain("tn-infinite-sentinel-row")
    expect(noMore).not.toContain("mantine-Loader-root")

    const disabled = render(<InfiniteSentinel query={makeQuery({ hasNextPage: true })} disabled />)
    expect(disabled).toContain('aria-hidden="true"')
    expect(disabled).not.toContain("tn-infinite-sentinel-row")
  })

  it("翻页失败时展示内置错误提示与重试按钮，点击重试期间切回显式加载行", () => {
    const builtin = render(<InfiniteSentinel query={makeQuery({ isFetchNextPageError: true })} />)
    expect(builtin).toContain("tn-infinite-sentinel-row")
    expect(builtin).toContain("加载失败")
    expect(builtin).toContain("重试")
    expect(builtin).not.toContain("mantine-Loader-root")

    const custom = render(
      <InfiniteSentinel
        query={makeQuery({ isFetchNextPageError: true })}
        errorLabel="网络异常"
        retryLabel="点击重试"
      />,
    )
    expect(custom).toContain("网络异常")
    expect(custom).toContain("点击重试")

    const retrying = render(
      <InfiniteSentinel query={makeQuery({ isFetchNextPageError: true, isFetchingNextPage: true })} />,
    )
    expect(retrying).toContain("mantine-Loader-root")
    expect(retrying).toContain("加载中…")
    expect(retrying).not.toContain("重试")
  })

  it("没有更多数据且传入 endMessage 时展示底部结束提示", () => {
    const html = render(<InfiniteSentinel query={makeQuery({ hasNextPage: false })} endMessage="已加载全部" />)
    expect(html).toContain("tn-infinite-sentinel-row")
    expect(html).toContain("已加载全部")
    expect(html).not.toContain('aria-hidden="true"')
  })

  it("放入 ScrollContainerProvider 内在服务端渲染中正常输出", () => {
    const html = render(
      <ScrollContainerProvider container={null}>
        <div>会话项</div>
        <InfiniteSentinel query={makeQuery({ isFetchingNextPage: true })} />
      </ScrollContainerProvider>,
    )
    expect(html).toContain("会话项")
    expect(html).toContain("mantine-Loader-root")
  })

  it("base.css 定义了哨兵防锚定与固定高度显式加载行样式", () => {
    expect(baseCss).toContain(".tn-infinite-sentinel")
    expect(baseCss).toContain("overflow-anchor: none;")
    expect(baseCss).toContain(".tn-infinite-sentinel-row")
    expect(baseCss).toContain("height: 44px;")
  })
})

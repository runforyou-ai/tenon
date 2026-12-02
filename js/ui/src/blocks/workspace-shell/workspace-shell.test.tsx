import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createMemoryHistory, createRootRoute, createRoute, Outlet } from "@tanstack/react-router"
import { createSession } from "@tenon/client"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AppRoot, createApp } from "../../app/app"
import type { MenuItem } from "../../app/menu"
import { UIProvider } from "../../theme/provider"
import { WorkspaceShell } from "."
import { aggregateBadges, partitionMobileTabs, resolveMobileNavVisible } from "./shared"

const stylesCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../styles.css"), "utf8")

/** 构造带收件箱与设置分组的最小 WorkspaceShell 应用并输出静态 HTML。 */
async function renderShell(opts: {
  initialEntry: string
  permissions: string[]
  settingsProp?: string
  navWidth?: number
  settingsNavWidth?: number
  banner?: React.ReactNode
  inboxDefaultCollapsed?: boolean
}) {
  const rootRoute = createRootRoute({
    component: () => (
      <WorkspaceShell
        title="Acme"
        settings={opts.settingsProp}
        navWidth={opts.navWidth}
        settingsNavWidth={opts.settingsNavWidth}
        banner={opts.banner}
        utilities={[{ id: "ops", node: <span data-testid="ws-utility">utility-slot</span> }]}
        account={{ name: "Alice", email: "alice@example.com" }}
      />
    ),
  })
  const inboxRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox",
    staticData: { title: "收件箱", icon: "inbox", order: 1, navDefaultCollapsed: opts.inboxDefaultCollapsed },
    component: () => <div>inbox-body</div>,
  })
  const ticketsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/tickets",
    staticData: { title: "工单", icon: "ticket", order: 2 },
    component: () => <div>tickets-body</div>,
  })
  const ticketsIndexRoute = createRoute({
    getParentRoute: () => ticketsRoute,
    path: "/",
    staticData: { title: "全部工单", order: 0 },
    component: () => <div>tickets-index</div>,
  })
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    staticData: { title: "设置", icon: "settings", order: 9 },
    component: () => <Outlet />,
  })
  const generalRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "/general",
    staticData: { title: "常规设置", icon: "settings", order: 0, permission: "settings:manage" },
    component: () => <div>general-body</div>,
  })
  const routeTree = rootRoute.addChildren([
    inboxRoute,
    ticketsRoute.addChildren([ticketsIndexRoute]),
    settingsRoute.addChildren([generalRoute]),
  ])
  const session = createSession({ load: async () => ({ account: "u1" }) })
  await session.restore()
  const app = createApp({
    id: "workspace-shell-test",
    routeTree,
    session,
    permissions: async () => opts.permissions,
    router: { history: createMemoryHistory({ initialEntries: [opts.initialEntry] }) },
  })
  await app.permissions()
  await app.router.load()
  const html = renderToStaticMarkup(
    <UIProvider env="test">
      <AppRoot app={app} />
    </UIProvider>,
  )
  app.dispose()
  return html
}

describe("WorkspaceShell", () => {
  it("将设置入口固定渲染在图标栏底部 utilities 与 account 之间，且不出现在中部模块区", async () => {
    const html = await renderShell({ initialEntry: "/inbox", permissions: ["settings:manage"] })
    const modulesMatch = html.match(/class="[^"]*tn-ws-modules[^"]*">([\s\S]*?)<\/div><div class="tn-ws-footer">/)
    const footerMatch = html.match(/class="tn-ws-footer">([\s\S]*?)<\/div><\/nav>/)

    expect(modulesMatch?.[1]).toContain('aria-label="收件箱"')
    expect(modulesMatch?.[1]).not.toContain('aria-label="设置"')

    const footer = footerMatch?.[1] ?? ""
    const utilityIndex = footer.indexOf("utility-slot")
    const settingsIndex = footer.indexOf('aria-label="设置"')
    const avatarIndex = footer.indexOf("tn-avatar")
    expect(utilityIndex).toBeGreaterThan(-1)
    expect(settingsIndex).toBeGreaterThan(utilityIndex)
    expect(avatarIndex).toBeGreaterThan(settingsIndex)
  })

  it("进入设置页时高亮底部设置按钮并支持末尾带斜杠的 settings 路径", async () => {
    const html = await renderShell({
      initialEntry: "/settings/general",
      permissions: ["settings:manage"],
      settingsProp: "/settings/",
    })
    const footerMatch = html.match(/class="tn-ws-footer">([\s\S]*?)<\/div><\/nav>/)
    const footer = footerMatch?.[1] ?? ""

    expect(footer).toContain('aria-label="设置"')
    expect(footer).toContain('aria-current="page"')
    expect(html).toContain("general-body")
  })

  it("当前用户对设置下全部子页均无权限时自动隐藏底部设置入口", async () => {
    const html = await renderShell({ initialEntry: "/inbox", permissions: [] })
    const footerMatch = html.match(/class="tn-ws-footer">([\s\S]*?)<\/div><\/nav>/)

    expect(footerMatch?.[1]).not.toContain('aria-label="设置"')
  })

  it("无论是否传入 banner，均保持 tn-ws-shell 外层结构稳定以避免子路由重挂", async () => {
    const withoutBanner = await renderShell({ initialEntry: "/inbox", permissions: [] })
    expect(withoutBanner).toContain('<div class="tn-ws-shell"><div class="tn-ws"')
    expect(withoutBanner).not.toContain('class="tn-ws-banner"')

    const withBanner = await renderShell({
      initialEntry: "/inbox",
      permissions: [],
      banner: <div>notice-bar</div>,
    })
    expect(withBanner).toContain('<div class="tn-ws-shell"><div class="tn-ws-banner"><div>notice-bar</div></div>')
    expect(withBanner).toContain('<div class="tn-ws"')
  })

  it("支持为设置页单独设置二级导航宽度，未设置时沿用 navWidth", async () => {
    const inboxHtml = await renderShell({
      initialEntry: "/inbox",
      permissions: ["settings:manage"],
      navWidth: 200,
      settingsNavWidth: 240,
    })
    expect(inboxHtml).toContain("--tn-ws-secondary:200px")

    const settingsHtml = await renderShell({
      initialEntry: "/settings/general",
      permissions: ["settings:manage"],
      navWidth: 200,
      settingsNavWidth: 240,
    })
    expect(settingsHtml).toContain("--tn-ws-secondary:240px")

    const fallbackHtml = await renderShell({
      initialEntry: "/settings/general",
      permissions: ["settings:manage"],
      navWidth: 200,
    })
    expect(fallbackHtml).toContain("--tn-ws-secondary:200px")
  })

  it("二级导航链接强制单行省略，样式约束覆盖内置项与自定义 nav 插槽项", async () => {
    const html = await renderShell({
      initialEntry: "/settings/general",
      permissions: ["settings:manage"],
    })
    expect(html).toContain('data-no-wrap="true"')
    expect(stylesCss).toContain(".tn-ws-secondary .mantine-NavLink-body")
    expect(stylesCss).toContain(".tn-ws-secondary .mantine-NavLink-label")
    expect(stylesCss).toContain(".tn-ws-secondary .mantine-NavLink-section")
  })

  it("支持按模块配置 navDefaultCollapsed 默认收起二级导航，未配置的模块默认展开", async () => {
    const collapsedHtml = await renderShell({
      initialEntry: "/inbox",
      permissions: ["settings:manage"],
      inboxDefaultCollapsed: true,
    })
    const expandedTicketsHtml = await renderShell({
      initialEntry: "/tickets",
      permissions: ["settings:manage"],
      inboxDefaultCollapsed: true,
    })
    expect(collapsedHtml).toContain('class="tn-ws"')
    expect(collapsedHtml).not.toContain('data-open="true"')
    expect(expandedTicketsHtml).toContain('data-open="true"')
  })
})

describe("手机端底部导航决策纯函数", () => {
  const mod = (id: string, extra: Partial<MenuItem> = {}): MenuItem => ({
    id,
    title: id,
    path: `/${id}`,
    ...extra,
  })

  it("partitionMobileTabs 按最大槽位数、mobileTab=false 与更多槽位准确划分主栏与溢出模块", () => {
    const list = [
      mod("inbox"),
      mod("tickets"),
      mod("contacts"),
      mod("ai", { mobileTab: false }),
      mod("reports"),
      mod("billing"),
    ]
    const withMore = partitionMobileTabs(list, 5, true)
    expect(withMore.primary.map((m) => m.id)).toEqual(["inbox", "tickets", "contacts", "reports"])
    expect(withMore.overflow.map((m) => m.id)).toEqual(["ai", "billing"])

    const withoutMore = partitionMobileTabs([mod("inbox"), mod("tickets"), mod("contacts")], 5, false)
    expect(withoutMore.primary.map((m) => m.id)).toEqual(["inbox", "tickets", "contacts"])
    expect(withoutMore.overflow).toEqual([])
  })

  it("aggregateBadges 汇总溢出模块数字徽标，存在非数字徽标时退化为红点", () => {
    expect(aggregateBadges([mod("a"), mod("b", { badge: 0 })])).toBeUndefined()
    expect(aggregateBadges([mod("a", { badge: 2 }), mod("b", { badge: 5 })])).toBe(7)
    expect(aggregateBadges([mod("a", { badge: 2 }), mod("b", { badge: true })])).toBe(true)
  })

  it("resolveMobileNavVisible 按 Hook、路由显式声明、设置子页与详情参数准确控制底栏显隐", () => {
    const inboxMod = mod("inbox", { params: { slug: "demo" } })
    expect(
      resolveMobileNavVisible({
        hiddenByHook: false,
        routeHideMobileNav: undefined,
        autoHideOnDetail: true,
        inSettings: false,
        pathname: "/demo/inbox",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo" } }],
        currentModule: inboxMod,
      }),
    ).toBe(true)

    expect(
      resolveMobileNavVisible({
        hiddenByHook: true,
        routeHideMobileNav: false,
        autoHideOnDetail: false,
        inSettings: false,
        pathname: "/demo/inbox",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo" } }],
        currentModule: inboxMod,
      }),
    ).toBe(false)

    expect(
      resolveMobileNavVisible({
        hiddenByHook: false,
        routeHideMobileNav: undefined,
        autoHideOnDetail: true,
        inSettings: false,
        pathname: "/demo/contacts/c1",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo", id: "c1" } }],
        currentModule: inboxMod,
      }),
    ).toBe(false)

    expect(
      resolveMobileNavVisible({
        hiddenByHook: false,
        routeHideMobileNav: false,
        autoHideOnDetail: true,
        inSettings: false,
        pathname: "/demo/contacts/c1",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo", id: "c1" } }],
        currentModule: inboxMod,
      }),
    ).toBe(true)

    expect(
      resolveMobileNavVisible({
        hiddenByHook: false,
        routeHideMobileNav: undefined,
        autoHideOnDetail: true,
        inSettings: true,
        pathname: "/demo/settings",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo" } }],
        currentModule: inboxMod,
      }),
    ).toBe(true)

    expect(
      resolveMobileNavVisible({
        hiddenByHook: false,
        routeHideMobileNav: undefined,
        autoHideOnDetail: true,
        inSettings: true,
        pathname: "/demo/settings/profile",
        settingsPath: "/demo/settings",
        matches: [{ params: { slug: "demo" } }],
        currentModule: inboxMod,
      }),
    ).toBe(false)
  })
})

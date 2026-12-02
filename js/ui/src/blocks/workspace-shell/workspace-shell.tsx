// WorkspaceShell：语义化多端自适应工作区外壳。
// 在桌面端呈献左轨图标栏 + 可折叠二级导航栏；在平板端收起二级栏为抽屉；在手机端自动切换为底部 Tab Bar + 原生“我的/更多”一级入口，并在进入详情或设置子页时沉浸隐藏底栏。

import { Box } from "@mantine/core"
import { Outlet, useMatches, useRouterState } from "@tanstack/react-router"
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useState } from "react"
import { SessionBoundary } from "../../app/app"
import { formatDocumentTitle, useDocumentTitle, usePageTitle } from "../../app/document-title"
import {
  type LayoutMode,
  NavControlProvider,
  useFullBleed,
  useLayoutState,
  useMobileNavHiddenRequested,
  useNarrow,
  useNavCollapseRequested,
  useNavigation,
  useRouteHideMobileNav,
  useSlotFilled,
} from "../../app/layout"
import { normalizePath } from "../../app/menu"
import { useAppBadge } from "../../app/pwa"
import { NewVersionNotice } from "../../app/version-notice"
import { ROUTE_LOADING_DELAY_MS, useDelayedLoading } from "../../components/loading"
import { PageBreadcrumbs } from "../../components/page"
import { DesktopRailRenderer } from "./desktop-rail"
import { MobileTabRenderer } from "./mobile-tabs"
import { resolveMobileNavVisible, SecondaryNavContent } from "./shared"
import type { WorkspaceShellProps } from "./types"

/** WorkspaceShell 是工作台与控制台的多端自适应应用外壳。 */
export function WorkspaceShell({
  title,
  logo,
  search,
  utilities,
  account,
  settings = "/settings",
  maxWidth = 1152,
  railWidth = 56,
  navWidth = 260,
  settingsNavWidth,
  headerHeight = 52,
  settingsSearch = false,
  compactQuery = "(max-width: 63.99em)",
  mobileQuery = "(max-width: 47.99em)",
  mobileMaxTabs = 5,
  mobileAutoHideOnDetail = true,
  mobileMore,
  documentTitle = true,
  titleBadge,
  banner,
  children,
}: WorkspaceShellProps): ReactNode {
  const { menu, active } = useNavigation()
  const matches = useMatches()
  const pageTitle = usePageTitle(false)
  const docTitle = formatDocumentTitle(pageTitle, title, titleBadge)
  useDocumentTitle(documentTitle ? docTitle : undefined)
  useAppBadge(titleBadge)

  const href = useRouterState({ select: (s) => s.location.href })
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const routerPending = useRouterState({ select: (s) => s.status === "pending" })

  const mobile = useNarrow(mobileQuery)
  const queriedCompact = useNarrow(compactQuery)
  const compact = mobile || queriedCompact
  const mode: LayoutMode = mobile ? "mobile" : compact ? "compact" : "desktop"

  const fullBleed = useFullBleed()
  // 路由切页默认瞬切，导航阻塞持续超过整页覆层延迟阈值（高于 preloadQueries 默认等待上限）时显示轻磨砂加载覆层。
  const busy = useDelayedLoading(routerPending, { delayMs: ROUTE_LOADING_DELAY_MS })
  const customNav = useSlotFilled("nav")
  const hasNavFooter = useSlotFilled("nav-footer")

  const [layout, setLayout] = useLayoutState()
  const requestedCollapse = useNavCollapseRequested()
  const [released, setReleased] = useState(false)
  useEffect(() => {
    if (!requestedCollapse) setReleased(false)
  }, [requestedCollapse])

  const [drawer, setDrawer] = useState(false)
  const [hubOpen, setHubOpen] = useState(false)
  const [settingsFilter, setSettingsFilter] = useState("")

  // 地址变化时自动收起窄屏抽屉并退出“我的/更多”面板。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在路由地址变更时关闭浮层与视图
  useEffect(() => {
    setDrawer(false)
    setHubOpen(false)
  }, [href])

  // 退出手机端时复位“我的/更多”全屏视图状态。
  useEffect(() => {
    if (!mobile) setHubOpen(false)
  }, [mobile])

  const settingsPath = normalizePath(settings)
  const modules = menu.filter((m) => m.path !== settingsPath)
  const settingsGroup = menu.find((m) => m.path === settingsPath)
  const inSettings = Boolean(settingsGroup && active[0] === settingsGroup.id)
  const current = inSettings ? settingsGroup : (modules.find((m) => m.id === active[0]) ?? modules[0])
  const hasSecondary = inSettings || customNav || hasNavFooter || Boolean(current?.children?.length)
  const items = current ? (current.children ?? []) : []

  const defaultCollapsed = Boolean(current?.navDefaultCollapsed)
  const savedCollapsed =
    current && layout.navCollapsedByModule && current.id in layout.navCollapsedByModule
      ? layout.navCollapsedByModule[current.id]
      : undefined
  const moduleCollapsed = savedCollapsed ?? defaultCollapsed
  const expanded = hasSecondary && (inSettings || (!moduleCollapsed && !(requestedCollapse && !released)))

  const setExpanded = useCallback(
    (next: boolean) => {
      if (next && requestedCollapse) setReleased(true)
      if (!current || inSettings) return
      setLayout({ navCollapsedByModule: { ...layout.navCollapsedByModule, [current.id]: !next } })
    },
    [current, inSettings, layout.navCollapsedByModule, requestedCollapse, setLayout],
  )

  const open = hasSecondary && (compact ? drawer : expanded)
  const setOpen = useCallback(
    (next: boolean) => {
      if (compact) setDrawer(next)
      else setExpanded(next)
    },
    [compact, setExpanded],
  )

  const hiddenByHook = useMobileNavHiddenRequested()
  const routeHideMobileNav = useRouteHideMobileNav()
  const mobileNavVisible = mobile
    ? resolveMobileNavVisible({
        hiddenByHook,
        routeHideMobileNav,
        autoHideOnDetail: mobileAutoHideOnDetail,
        inSettings,
        pathname,
        settingsPath: settingsGroup?.path ?? settingsPath,
        matches,
        currentModule: current,
      })
    : false

  const navControl = useMemo(
    () => ({
      hasNav: hasSecondary,
      open,
      compact,
      mode,
      mobile,
      mobileNavVisible,
      inSettings,
      settingsPath: settingsGroup?.path,
      openNav: () => {
        if (hasSecondary) setOpen(true)
      },
      closeNav: () => setOpen(false),
      toggleNav: () => {
        if (hasSecondary) setOpen(!open)
      },
    }),
    [hasSecondary, open, compact, mode, mobile, mobileNavVisible, inSettings, settingsGroup?.path, setOpen],
  )

  const secondary = (
    <SecondaryNavContent
      current={current}
      items={items}
      active={active}
      inSettings={inSettings}
      settingsSearch={settingsSearch}
      search={settingsFilter}
      onSearchChange={setSettingsFilter}
      customNav={customNav}
      hasNavFooter={hasNavFooter}
      compact={compact}
      onCloseDrawer={() => setDrawer(false)}
      onCollapseDesktop={() => setExpanded(false)}
    />
  )

  const activeNavWidth = inSettings ? (settingsNavWidth ?? navWidth) : navWidth
  const vars = {
    "--tn-ws-rail": `${railWidth}px`,
    "--tn-ws-secondary": `${activeNavWidth}px`,
    "--tn-ws-header": `${headerHeight}px`,
  } as CSSProperties

  const mainContent = (
    <main id="main-content" tabIndex={-1} className="tn-ws-main" data-full-bleed={fullBleed || undefined}>
      {fullBleed ? (
        <div className="tn-ws-full">
          <SessionBoundary>{children ?? <Outlet />}</SessionBoundary>
        </div>
      ) : (
        <Box maw={maxWidth} mx="auto" className="tn-ws-page">
          <PageBreadcrumbs show={!inSettings}>
            <SessionBoundary>{children ?? <Outlet />}</SessionBoundary>
          </PageBreadcrumbs>
        </Box>
      )}
    </main>
  )

  return (
    <NavControlProvider value={navControl}>
      <div
        className="tn-ws-shell"
        data-mobile={mobile || undefined}
        data-mobile-nav={mobile ? (mobileNavVisible ? "visible" : "hidden") : undefined}
      >
        {banner && <div className="tn-ws-banner">{banner}</div>}
        {mobile ? (
          <MobileTabRenderer
            title={title}
            logo={logo}
            search={search}
            utilities={utilities}
            account={account}
            modules={modules}
            settingsGroup={settingsGroup}
            settingsPath={settingsGroup?.path ?? settingsPath}
            current={current}
            inSettings={inSettings}
            hasSecondary={hasSecondary}
            drawer={drawer}
            setDrawer={setDrawer}
            hubOpen={hubOpen}
            setHubOpen={setHubOpen}
            mobileMaxTabs={mobileMaxTabs}
            mobileNavVisible={mobileNavVisible}
            mobileMore={mobileMore}
            secondary={secondary}
            vars={vars}
            busy={busy}
            content={mainContent}
          />
        ) : (
          <DesktopRailRenderer
            title={title}
            logo={logo}
            search={search}
            utilities={utilities}
            account={account}
            modules={modules}
            settingsGroup={settingsGroup}
            current={current}
            inSettings={inSettings}
            hasSecondary={hasSecondary}
            compact={compact}
            open={open}
            expanded={expanded}
            drawer={drawer}
            setDrawer={setDrawer}
            setExpanded={setExpanded}
            secondary={secondary}
            vars={vars}
            busy={busy}
            content={mainContent}
          />
        )}
      </div>
      <NewVersionNotice />
    </NavControlProvider>
  )
}

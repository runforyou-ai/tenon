// WorkspaceShell 桌面与手机渲染器共用的导航分组、二级导航内容区与底栏决策纯函数。

import { ActionIcon, Collapse, Group, NavLink, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core"
import { IconChevronRight, IconLayoutSidebarLeftCollapse, IconSearch, IconX } from "@tabler/icons-react"
import { Link } from "@tanstack/react-router"
import { Fragment, type ReactNode } from "react"
import { Slot, useRailSectionState } from "../../app/layout"
import { filterMenuItems, type MenuItem, normalizePath } from "../../app/menu"
import { MenuBadge } from "../../components/menu-badge"
import { useText } from "../../i18n/i18n"
import { Icon } from "../../theme/icons"
import type { NavSectionProps, WorkspaceSearchAction, WorkspaceUtility } from "./types"

/** NavSection 是二级导航中的一个分组：上方细分隔线、小号分组标题（可选折叠与右侧操作）和组内导航项。 */
export function NavSection({
  title,
  action,
  collapsible = false,
  defaultOpened = true,
  storeKey,
  children,
}: NavSectionProps): ReactNode {
  const [opened, setOpened] = useRailSectionState(collapsible ? storeKey : undefined, defaultOpened)
  return (
    <Stack gap={2} className="tn-ws-section">
      <div className="tn-ws-section-header">
        {collapsible ? (
          <UnstyledButton
            className="tn-ws-section-title"
            data-collapsible=""
            data-opened={opened || undefined}
            aria-expanded={opened}
            onClick={() => setOpened(!opened)}
          >
            <IconChevronRight size={12} stroke={2} className="tn-ws-section-chevron" />
            <span className="tn-ws-section-label">{title}</span>
          </UnstyledButton>
        ) : (
          <div className="tn-ws-section-title">
            <span className="tn-ws-section-label">{title}</span>
          </div>
        )}
        {action && <div className="tn-ws-section-action">{action}</div>}
      </div>
      {collapsible ? (
        <Collapse expanded={opened}>
          <Stack gap={2}>{children}</Stack>
        </Collapse>
      ) : (
        children
      )}
    </Stack>
  )
}

/** 从当前路由的查询参数中挑出 keys 指定的非空参数，供同模块二级导航切换时保留共享筛选条件。 */
function pickSearch(
  current: Record<string, unknown>,
  keys: readonly string[] | undefined,
): Record<string, unknown> | undefined {
  if (!keys?.length) return undefined
  const out: Record<string, unknown> = {}
  let any = false
  for (const k of keys) {
    const v = current[k]
    if (v !== undefined && v !== null && v !== "") {
      out[k] = v
      any = true
    }
  }
  return any ? out : undefined
}

/** NavItems 渲染二级导航中的链接，分组展开成一节。 */
export function NavItems({
  items,
  active,
  onNavigate,
}: {
  items: readonly MenuItem[]
  active: readonly string[]
  onNavigate(): void
}): ReactNode {
  return items.map((item) =>
    item.children ? (
      <NavSection key={item.id} title={item.title}>
        <NavItems items={item.children} active={active} onNavigate={onNavigate} />
      </NavSection>
    ) : (
      <NavLink
        key={item.id}
        component={Link}
        to={item.path}
        search={
          item.preserveSearch?.length
            ? (((prev: Record<string, unknown>) => pickSearch(prev, item.preserveSearch) ?? {}) as never)
            : undefined
        }
        label={item.title}
        noWrap
        leftSection={item.icon ? <Icon name={item.icon} size={16} /> : undefined}
        rightSection={<MenuBadge value={item.badge} />}
        active={active.includes(item.id)}
        onClick={onNavigate}
      />
    ),
  )
}

/** 渲染二级导航的完整内部骨架（顶栏、自定义 nav 插槽或路由菜单、nav-footer 插槽）。 */
export function SecondaryNavContent({
  current,
  items,
  active,
  inSettings,
  settingsSearch,
  search,
  onSearchChange,
  customNav,
  hasNavFooter,
  compact,
  onCloseDrawer,
  onCollapseDesktop,
}: {
  current: MenuItem | undefined
  items: readonly MenuItem[]
  active: readonly string[]
  inSettings: boolean
  settingsSearch: boolean
  search: string
  onSearchChange: (next: string) => void
  customNav: boolean
  hasNavFooter: boolean
  compact: boolean
  onCloseDrawer: () => void
  onCollapseDesktop: () => void
}): ReactNode {
  const t = useText()
  return (
    <>
      <Group className="tn-ws-secondary-header" gap="xs" wrap="nowrap">
        <Text fw={600} truncate style={{ flex: 1 }}>
          {current?.title}
        </Text>
        {compact ? (
          <ActionIcon variant="subtle" color="gray" aria-label={t("tenon.common.close")} onClick={onCloseDrawer}>
            <IconX size={18} stroke={1.6} />
          </ActionIcon>
        ) : (
          !inSettings && (
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={t("tenon.workspace.collapse_nav")}
              onClick={onCollapseDesktop}
            >
              <IconLayoutSidebarLeftCollapse size={18} stroke={1.6} />
            </ActionIcon>
          )
        )}
      </Group>
      <ScrollArea className="tn-ws-secondary-content" type="hover">
        <Stack
          gap={2}
          p={8}
          component="nav"
          aria-label={current?.title}
          onClick={(e) => {
            if (compact && (e.target as HTMLElement).closest(".mantine-NavLink-root, a[href]")) onCloseDrawer()
          }}
        >
          {customNav && !inSettings && <Slot name="nav" />}
          {inSettings && settingsSearch && (
            <TextInput
              placeholder={t("tenon.common.search")}
              aria-label={t("tenon.workspace.search_settings")}
              leftSection={<IconSearch size={14} />}
              value={search}
              onChange={(e) => onSearchChange(e.currentTarget.value)}
              mb={6}
            />
          )}
          {(!customNav || inSettings) && (
            <NavItems
              items={inSettings && settingsSearch ? filterMenuItems(items, search) : items}
              active={active}
              onNavigate={() => compact && onCloseDrawer()}
            />
          )}
        </Stack>
      </ScrollArea>
      {hasNavFooter && !inSettings && (
        <Stack
          gap={2}
          p={8}
          className="tn-ws-secondary-footer"
          onClick={(e) => {
            if (compact && (e.target as HTMLElement).closest(".mantine-NavLink-root, a[href]")) onCloseDrawer()
          }}
        >
          <Slot name="nav-footer" />
        </Stack>
      )}
    </>
  )
}

/** 判断 search 参数是否为结构化语义搜索动作。 */
export function isSearchAction(search: WorkspaceSearchAction | ReactNode): search is WorkspaceSearchAction {
  return Boolean(search && typeof search === "object" && "onClick" in search && "label" in search)
}

/** 按目标形态过滤工具入口数组，或者透传自定义 ReactNode。 */
export function renderUtilities(
  utilities: readonly WorkspaceUtility[] | ReactNode,
  target: "desktop" | "mobile",
): ReactNode {
  if (!utilities) return null
  if (Array.isArray(utilities)) {
    const filtered = (utilities as readonly WorkspaceUtility[]).filter((u) =>
      target === "desktop" ? u.desktop !== false : u.mobile !== false,
    )
    if (filtered.length === 0) return null
    return filtered.map((u) => <Fragment key={u.id}>{u.node}</Fragment>)
  }
  return utilities as ReactNode
}

/** 聚合溢出模块的未读徽标：纯数字求和，存在非数字徽标时退化为小红点。 */
export function aggregateBadges(items: readonly MenuItem[]): number | boolean | undefined {
  let sum = 0
  let hasNumber = false
  let hasDot = false
  for (const item of items) {
    const b = item.badge
    if (b === undefined || b === null || b === false || b === 0 || b === "") continue
    if (typeof b === "number" && Number.isFinite(b) && b > 0) {
      sum += b
      hasNumber = true
    } else {
      hasDot = true
    }
  }
  if (hasDot) return true
  if (hasNumber && sum > 0) return sum
  return undefined
}

/** 将一级模块按容量限制拆分为直接显示在底部导航栏的主模块与收进“更多”页的溢出模块。 */
export function partitionMobileTabs(
  modules: readonly MenuItem[],
  maxTabs: number,
  hasMoreSlot: boolean,
): { primary: MenuItem[]; overflow: MenuItem[] } {
  const clampedMax = Math.max(3, Math.min(5, maxTabs))
  const capacity = hasMoreSlot ? clampedMax - 1 : clampedMax
  const candidates = modules.filter((m) => m.mobileTab !== false)
  const primary = candidates.slice(0, capacity)
  const primaryIds = new Set(primary.map((m) => m.id))
  const overflow = modules.filter((m) => !primaryIds.has(m.id))
  return { primary, overflow }
}

/** 判断最深层匹配路由是否引入了所属模块之外的路径参数（即进入详情页）。 */
export function isDetailMatch(
  matches: readonly { params?: Record<string, unknown> }[],
  currentModule: MenuItem | undefined,
): boolean {
  const deepest = matches.at(-1)
  if (!deepest?.params) return false
  const moduleKeys = new Set(Object.keys(currentModule?.params ?? {}))
  return Object.keys(deepest.params).some((k) => !moduleKeys.has(k))
}

/** 统一决定手机端底部导航栏是否可见（优先级：Hook > 路由显式声明 > 自动详情/设置子页规则）。 */
export function resolveMobileNavVisible(opts: {
  hiddenByHook: boolean
  routeHideMobileNav: boolean | undefined
  autoHideOnDetail: boolean
  inSettings: boolean
  pathname: string
  settingsPath: string
  matches: readonly { params?: Record<string, unknown> }[]
  currentModule: MenuItem | undefined
}): boolean {
  if (opts.hiddenByHook) return false
  if (opts.routeHideMobileNav !== undefined) return !opts.routeHideMobileNav
  if (opts.autoHideOnDetail) {
    if (opts.inSettings && normalizePath(opts.pathname) !== normalizePath(opts.settingsPath)) {
      return false
    }
    if (isDetailMatch(opts.matches, opts.currentModule)) {
      return false
    }
  }
  return true
}

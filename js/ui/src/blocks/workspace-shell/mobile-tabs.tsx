// WorkspaceShell 手机端渲染器：100% 宽度内容区 + 底部导航栏 + 原生“我的/更多”一级视图 + 抽屉式二级导航。

import {
  ActionIcon,
  Avatar,
  Box,
  Drawer,
  Group,
  Indicator,
  ScrollArea,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core"
import { IconChevronRight, IconDots, IconSearch, IconSettings } from "@tabler/icons-react"
import { useNavigate } from "@tanstack/react-router"
import { Activity, type CSSProperties, type ReactNode } from "react"
import { firstPage, type MenuItem } from "../../app/menu"
import { LoadingOverlay } from "../../components/loading"
import { MenuBadge } from "../../components/menu-badge"
import { useText } from "../../i18n/i18n"
import { Icon } from "../../theme/icons"
import { UserMenu } from "../user-menu"
import { aggregateBadges, isSearchAction, partitionMobileTabs, renderUtilities } from "./shared"
import type { WorkspaceAccount, WorkspaceMoreTabOption, WorkspaceSearchAction, WorkspaceUtility } from "./types"

export interface MobileTabRendererProps {
  title: string
  logo?: ReactNode
  search?: WorkspaceSearchAction | ReactNode
  utilities?: readonly WorkspaceUtility[] | ReactNode
  account?: WorkspaceAccount
  modules: readonly MenuItem[]
  settingsGroup: MenuItem | undefined
  settingsPath: string
  current: MenuItem | undefined
  inSettings: boolean
  hasSecondary: boolean
  drawer: boolean
  setDrawer: (next: boolean | ((prev: boolean) => boolean)) => void
  hubOpen: boolean
  setHubOpen: (next: boolean | ((prev: boolean) => boolean)) => void
  mobileMaxTabs: number
  mobileNavVisible: boolean
  mobileMore?: WorkspaceMoreTabOption
  secondary: ReactNode
  vars: CSSProperties
  busy: boolean
  content: ReactNode
}

/** 渲染手机端的底部导航栏、沉浸内容区及“我的/更多”一级入口页。 */
export function MobileTabRenderer({
  title,
  logo,
  search,
  utilities,
  account,
  modules,
  settingsGroup,
  settingsPath,
  current,
  inSettings,
  hasSecondary,
  drawer,
  setDrawer,
  hubOpen,
  setHubOpen,
  mobileMaxTabs,
  mobileNavVisible,
  mobileMore,
  secondary,
  vars,
  busy,
  content,
}: MobileTabRendererProps): ReactNode {
  const t = useText()
  const navigate = useNavigate()

  const mobileUtilities = renderUtilities(utilities, "mobile")
  const hasMoreSlot = Boolean(
    account ||
      settingsGroup ||
      search ||
      mobileUtilities ||
      modules.some((m) => m.mobileTab === false) ||
      modules.length > mobileMaxTabs,
  )
  const { primary, overflow } = partitionMobileTabs(modules, mobileMaxTabs, hasMoreSlot)
  const overflowBadge = aggregateBadges(overflow)
  const moreActive =
    hubOpen || (!inSettings && overflow.some((m) => m.id === current?.id)) || (inSettings && mobileNavVisible)

  const navigateToModule = (m: MenuItem) => {
    setHubOpen(false)
    const to = m.children ? firstPage(m.children) : m.path
    if (to) void navigate({ to })
  }

  const navCard = (overflow.length > 0 || settingsGroup) && (
    <div className="tn-account-card">
      {overflow.map((m) => (
        <UnstyledButton key={m.id} type="button" className="tn-account-item" onClick={() => navigateToModule(m)}>
          {m.icon && (
            <span className="tn-account-item-icon">
              <Icon name={m.icon} size={18} stroke={1.6} />
            </span>
          )}
          <Text size="sm" truncate style={{ flex: 1 }}>
            {m.title}
          </Text>
          <MenuBadge value={m.badge} />
          <IconChevronRight size={16} stroke={1.6} className="tn-account-item-chevron" />
        </UnstyledButton>
      ))}
      {settingsGroup && (
        <UnstyledButton
          type="button"
          className="tn-account-item"
          onClick={() => {
            setHubOpen(false)
            void navigate({ to: settingsPath })
          }}
        >
          <span className="tn-account-item-icon">
            <Icon name={settingsGroup.icon ?? "settings"} size={18} stroke={1.6} />
          </span>
          <Text size="sm" truncate style={{ flex: 1 }}>
            {settingsGroup.title}
          </Text>
          <MenuBadge value={settingsGroup.badge} />
          <IconChevronRight size={16} stroke={1.6} className="tn-account-item-chevron" />
        </UnstyledButton>
      )}
    </div>
  )

  const searchControl = isSearchAction(search) ? (
    <ActionIcon variant="subtle" color="gray" size="lg" aria-label={search.label} onClick={search.onClick}>
      {search.icon ?? <IconSearch size={20} stroke={1.6} />}
    </ActionIcon>
  ) : (
    search
  )

  const moreLabel =
    mobileMore?.label ?? (overflow.length > 0 || !account ? t("tenon.workspace.more") : t("tenon.workspace.account"))

  const moreIcon =
    mobileMore?.icon ??
    (account && overflow.length === 0 ? (
      <Indicator
        inline
        color={account.statusColor}
        size={8}
        offset={2}
        position="bottom-end"
        withBorder
        disabled={!account.statusColor}
      >
        <Avatar src={account.avatar} size={22} radius="xl" color="brand">
          {account.name?.slice(0, 1)}
        </Avatar>
      </Indicator>
    ) : account ? (
      <Indicator
        inline
        color={account.statusColor}
        size={8}
        offset={2}
        position="bottom-end"
        withBorder
        disabled={!account.statusColor}
      >
        <IconDots size={20} stroke={1.7} />
      </Indicator>
    ) : (
      <IconSettings size={20} stroke={1.7} />
    ))

  return (
    <div className="tn-ws" data-mobile="true" data-compact="true" style={vars}>
      <a className="tn-skip-link" href="#main-content">
        {t("tenon.layout.skip_to_content")}
      </a>

      <Activity mode={hubOpen ? "hidden" : "visible"}>
        <div className="tn-ws-workspace">
          {hasSecondary && (
            <Drawer
              opened={drawer}
              onClose={() => setDrawer(false)}
              size={288}
              padding={0}
              withCloseButton={false}
              styles={{ body: { padding: 0 } }}
            >
              <div className="tn-ws-secondary-drawer" style={vars}>
                {secondary}
              </div>
            </Drawer>
          )}
          <div className="tn-ws-main-shell" data-loading-active={busy || undefined} aria-busy={busy || undefined}>
            {content}
            <LoadingOverlay visible={busy} />
          </div>
        </div>
      </Activity>

      {hubOpen && (
        <Box className="tn-ws-mobile-hub">
          <Group className="tn-ws-mobile-hub-header" gap="xs" wrap="nowrap">
            {logo ?? <span className="tn-brand-mark">{(title.trim() || "T").slice(0, 1)}</span>}
            <Text fw={600} size="sm" truncate style={{ flex: 1 }}>
              {title}
            </Text>
            <Group gap={4} wrap="nowrap">
              {searchControl}
              {mobileUtilities}
            </Group>
          </Group>
          <ScrollArea className="tn-ws-mobile-hub-scroll">
            <Box p="md">
              {account ? (
                <UserMenu {...account} mode="inline" navSection={navCard} onClose={() => setHubOpen(false)} />
              ) : (
                <Stack gap="sm">{navCard}</Stack>
              )}
            </Box>
          </ScrollArea>
        </Box>
      )}

      {mobileNavVisible && (
        <nav className="tn-ws-mobile-bar" aria-label={t("tenon.workspace.modules")}>
          {primary.map((m) => {
            const isActive = !hubOpen && !inSettings && current?.id === m.id
            return (
              <UnstyledButton
                key={m.id}
                type="button"
                className="tn-ws-mobile-tab"
                aria-label={m.title}
                aria-current={isActive ? "page" : undefined}
                onClick={() => {
                  if (hubOpen) {
                    setHubOpen(false)
                    if (!(!inSettings && current?.id === m.id)) {
                      navigateToModule(m)
                    }
                    return
                  }
                  if (!isActive) {
                    navigateToModule(m)
                  } else if (hasSecondary) {
                    setDrawer((d) => !d)
                  }
                }}
              >
                <span className="tn-ws-mobile-tab-icon">
                  <Icon name={m.icon} size={20} stroke={isActive ? 2 : 1.7} />
                  {m.badge !== undefined && (
                    <span className="tn-ws-mobile-tab-badge">
                      <MenuBadge value={m.badge} />
                    </span>
                  )}
                </span>
                <span className="tn-ws-mobile-tab-label">{m.mobileTitle ?? m.title}</span>
              </UnstyledButton>
            )
          })}

          {hasMoreSlot && (
            <UnstyledButton
              type="button"
              className="tn-ws-mobile-tab"
              aria-current={moreActive ? "page" : undefined}
              onClick={() => setHubOpen((prev) => !prev)}
            >
              <span className="tn-ws-mobile-tab-icon">
                {moreIcon}
                {overflowBadge !== undefined && (
                  <span className="tn-ws-mobile-tab-badge">
                    <MenuBadge value={overflowBadge} />
                  </span>
                )}
              </span>
              <span className="tn-ws-mobile-tab-label">{moreLabel}</span>
            </UnstyledButton>
          )}
        </nav>
      )}
    </div>
  )
}

// WorkspaceShell 桌面与平板渲染器：左侧 56px 模块图标栏 + 可折叠二级导航栏（平板自动退为抽屉）+ 圆角工作区卡片。

import { Drawer, Stack, Tooltip, UnstyledButton } from "@mantine/core"
import { useOs } from "@mantine/hooks"
import { IconLayoutSidebarLeftExpand, IconSearch } from "@tabler/icons-react"
import { useNavigate } from "@tanstack/react-router"
import type { CSSProperties, ReactNode } from "react"
import { firstPage, type MenuItem } from "../../app/menu"
import { LoadingOverlay } from "../../components/loading"
import { MenuBadge } from "../../components/menu-badge"
import { useText } from "../../i18n/i18n"
import { formatShortcut } from "../../theme/context-menu"
import { Icon } from "../../theme/icons"
import { UserMenu } from "../user-menu"
import { isSearchAction, renderUtilities } from "./shared"
import type { WorkspaceAccount, WorkspaceSearchAction, WorkspaceUtility } from "./types"

export interface DesktopRailRendererProps {
  title: string
  logo?: ReactNode
  search?: WorkspaceSearchAction | ReactNode
  utilities?: readonly WorkspaceUtility[] | ReactNode
  account?: WorkspaceAccount
  modules: readonly MenuItem[]
  settingsGroup: MenuItem | undefined
  current: MenuItem | undefined
  inSettings: boolean
  hasSecondary: boolean
  compact: boolean
  open: boolean
  expanded: boolean
  drawer: boolean
  setDrawer: (next: boolean | ((prev: boolean) => boolean)) => void
  setExpanded: (next: boolean) => void
  secondary: ReactNode
  vars: CSSProperties
  busy: boolean
  content: ReactNode
}

/** 渲染桌面与平板紧凑形态的工作区双栏壳层。 */
export function DesktopRailRenderer({
  title,
  logo,
  search,
  utilities,
  account,
  modules,
  settingsGroup,
  current,
  inSettings,
  hasSecondary,
  compact,
  open,
  expanded,
  drawer,
  setDrawer,
  setExpanded,
  secondary,
  vars,
  busy,
  content,
}: DesktopRailRendererProps): ReactNode {
  const t = useText()
  const navigate = useNavigate()
  const os = useOs()
  const isMac = os === "macos" || os === "ios"

  const renderRailButton = (m: MenuItem, isActive: boolean, fallbackIcon?: string) => {
    const expandHere = hasSecondary && isActive && !compact && !expanded
    return (
      <Tooltip key={m.id} label={expandHere ? t("tenon.common.expand") : m.title} position="right" openDelay={350}>
        <UnstyledButton
          className="tn-ws-module"
          aria-label={m.title}
          aria-current={isActive ? "page" : undefined}
          data-expand={expandHere || undefined}
          onClick={() => {
            if (!isActive) {
              const to = m.children ? firstPage(m.children) : m.path
              if (to) void navigate({ to })
            } else if (!hasSecondary) {
              return
            } else if (compact) {
              setDrawer((d) => !d)
            } else if (!expanded) {
              setExpanded(true)
            }
          }}
        >
          <span className="tn-ws-module-icon">
            <Icon name={m.icon ?? fallbackIcon} size={20} />
          </span>
          {m.badge !== undefined && (
            <span className="tn-ws-module-badge">
              <MenuBadge value={m.badge} />
            </span>
          )}
          {expandHere && <IconLayoutSidebarLeftExpand className="tn-ws-module-expand" size={20} stroke={1.6} />}
        </UnstyledButton>
      </Tooltip>
    )
  }

  const searchSlot = isSearchAction(search) ? (
    <Tooltip
      label={search.shortcut ? `${search.label}  ${formatShortcut(search.shortcut, isMac)}` : search.label}
      position="right"
      openDelay={350}
    >
      <UnstyledButton className="tn-ws-module" aria-label={search.label} onClick={search.onClick}>
        {search.icon ?? <IconSearch size={20} stroke={1.6} />}
      </UnstyledButton>
    </Tooltip>
  ) : (
    search
  )

  const desktopUtilities = renderUtilities(utilities, "desktop")

  return (
    <div className="tn-ws" data-open={open || undefined} data-compact={compact || undefined} style={vars}>
      <a className="tn-skip-link" href="#main-content">
        {t("tenon.layout.skip_to_content")}
      </a>
      <nav className="tn-ws-rail" aria-label={t("tenon.workspace.modules")}>
        <div className="tn-ws-logo" title={title}>
          {logo ?? <span className="tn-brand-mark">{(title.trim() || "T").slice(0, 1)}</span>}
        </div>
        {searchSlot && <div className="tn-ws-top">{searchSlot}</div>}
        <Stack gap={6} align="center" className="tn-ws-modules">
          {modules.map((m) => renderRailButton(m, !inSettings && current?.id === m.id))}
        </Stack>
        <div className="tn-ws-footer">
          {desktopUtilities}
          {settingsGroup && renderRailButton(settingsGroup, inSettings, "settings")}
          {account && <UserMenu {...account} position="right-end" mode="popover" />}
        </div>
      </nav>
      <div className="tn-ws-workspace">
        {compact ? (
          hasSecondary && (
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
          )
        ) : (
          <aside
            className="tn-ws-secondary"
            aria-label={t("tenon.workspace.secondary")}
            aria-hidden={!expanded}
            inert={!expanded}
          >
            <div className="tn-ws-secondary-inner">{secondary}</div>
          </aside>
        )}
        <div className="tn-ws-main-shell" data-loading-active={busy || undefined} aria-busy={busy || undefined}>
          {content}
          <LoadingOverlay visible={busy} />
        </div>
      </div>
    </div>
  )
}

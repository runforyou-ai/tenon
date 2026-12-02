// 设置模块首页（SettingsIndex）：
// 桌面端自动重定向到第一个有权限的设置子页（由左侧二级导航承载目录）；手机端渲染原生分组设置目录页，点击后推入具体设置页。

import { Stack, Text, TextInput, UnstyledButton } from "@mantine/core"
import { IconChevronRight, IconSearch } from "@tabler/icons-react"
import { useNavigate } from "@tanstack/react-router"
import { type ReactNode, useEffect, useMemo, useState } from "react"
import { useLayoutMode, useNavControl, useNavigation } from "../app/layout"
import { filterMenuItems, firstPage, type MenuItem, normalizePath } from "../app/menu"
import { MenuBadge } from "../components/menu-badge"
import { Page } from "../components/page"
import { useText } from "../i18n/i18n"
import { Icon } from "../theme/icons"

/** SettingsIndex 的选项。 */
export interface SettingsIndexProps {
  /** 设置路由根路径；未传时取所在 WorkspaceShell 的 settings 路径（缺省 "/settings"）。 */
  settingsPath?: string
  /** 手机端设置目录是否显示搜索框，默认 true。 */
  searchable?: boolean
  /** 手机端设置目录页标题，未传时取路由或框架默认标题。 */
  title?: ReactNode
}

/** 设置模块入口页：桌面跳转至首项设置页，手机渲染分组目录卡片。 */
export function SettingsIndex({ settingsPath, searchable = true, title }: SettingsIndexProps): ReactNode {
  const t = useText()
  const nav = useNavControl()
  const { mobile } = useLayoutMode()
  const { menu } = useNavigation()
  const navigate = useNavigate()
  const [query, setQuery] = useState("")

  const targetPath = normalizePath(settingsPath ?? nav?.settingsPath ?? "/settings")
  const settingsGroup = menu.find((m) => normalizePath(m.path) === targetPath)
  const items = settingsGroup?.children ?? []
  const first = useMemo(() => (items.length > 0 ? firstPage(items) : undefined), [items])

  useEffect(() => {
    if (mobile || !first) return
    void navigate({ to: first, replace: true })
  }, [first, mobile, navigate])

  const filtered = useMemo(() => (searchable ? filterMenuItems(items, query) : items), [items, query, searchable])

  if (!mobile) return null

  const groups: { id: string; title?: string; items: MenuItem[] }[] = []
  let loose: MenuItem[] = []
  const flushLoose = () => {
    if (loose.length > 0) {
      groups.push({ id: `group-${groups.length}`, items: loose })
      loose = []
    }
  }
  for (const item of filtered) {
    if (item.children?.length) {
      flushLoose()
      groups.push({ id: item.id, title: item.title, items: item.children })
    } else {
      loose.push(item)
    }
  }
  flushLoose()

  return (
    <Page title={title ?? settingsGroup?.title ?? t("tenon.workspace.settings_directory")} breadcrumbs={false}>
      <Stack gap="md" className="tn-settings-dir">
        {searchable && (
          <TextInput
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder={t("tenon.workspace.search_settings")}
            aria-label={t("tenon.workspace.search_settings")}
            leftSection={<IconSearch size={16} stroke={1.6} />}
          />
        )}
        {groups.map((group) => (
          <Stack key={group.id} gap={6}>
            {group.title && (
              <Text size="xs" fw={600} c="dimmed" px={4}>
                {group.title}
              </Text>
            )}
            <div className="tn-settings-dir-card">
              {group.items.map((item) => (
                <UnstyledButton
                  key={item.id}
                  type="button"
                  className="tn-settings-dir-item"
                  onClick={() => void navigate({ to: item.path })}
                >
                  {item.icon && (
                    <span className="tn-settings-dir-icon">
                      <Icon name={item.icon} size={18} stroke={1.6} />
                    </span>
                  )}
                  <Text size="sm" fw={500} truncate style={{ flex: 1 }}>
                    {item.title}
                  </Text>
                  <MenuBadge value={item.badge} />
                  <IconChevronRight size={16} stroke={1.6} className="tn-settings-dir-chevron" />
                </UnstyledButton>
              ))}
            </div>
          </Stack>
        ))}
      </Stack>
    </Page>
  )
}

// WorkspaceShell 的公开类型定义，描述工作区级语义结构、工具入口、账号区块与导航分组。

import type { MantineColor } from "@mantine/core"
import type { ReactNode } from "react"
import type { AccountActionItem } from "../user-menu"

/** 语义化的全局搜索入口，桌面端呈现在左轨顶部，手机端呈现在“我的/更多”页顶栏。 */
export interface WorkspaceSearchAction {
  id?: string
  label: string
  icon?: ReactNode
  /** 快捷键提示（例如 "Mod+K"），用于桌面悬停提示。 */
  shortcut?: string
  onClick: () => void
}

/** 语义化的辅助工具入口（例如后台任务中心、安装引导），可按桌面或手机形态控制显隐。 */
export interface WorkspaceUtility {
  id: string
  node: ReactNode
  /** 是否在桌面与平板左轨底部显示，默认 true。 */
  desktop?: boolean
  /** 是否在手机端“我的/更多”页顶栏显示，默认 true。 */
  mobile?: boolean
}

/** 语义化的账号面板配置，由 WorkspaceShell 自动按桌面 Popover 或手机内联卡片呈现。 */
export interface WorkspaceAccount {
  name?: string
  email?: string
  avatar?: string
  statusColor?: MantineColor
  logout?: () => Promise<unknown>
  items?: AccountActionItem[]
  /** 额外业务区块（如工作区切换、坐席在线状态），与 user-menu 插槽共用同一呈现模式。 */
  sections?: ReactNode
  colorScheme?: boolean
}

/** 手机端底部最右侧“我的/更多”入口的自定义选项。 */
export interface WorkspaceMoreTabOption {
  label?: ReactNode
  icon?: ReactNode
}

/** WorkspaceShell 的选项。 */
export interface WorkspaceShellProps {
  /** 应用或当前工作区的名称。 */
  title: string
  /** 工作区或应用标志，默认显示名称首字。 */
  logo?: ReactNode
  /** 全局搜索入口（语义描述或自定义节点）。 */
  search?: WorkspaceSearchAction | ReactNode
  /** 辅助工具入口列表或自定义节点。 */
  utilities?: readonly WorkspaceUtility[] | ReactNode
  /** 当前登录账号与业务扩展区块配置。 */
  account?: WorkspaceAccount
  /** 设置模块根路径，默认 "/settings"。 */
  settings?: string
  /** 常规页面内容区最大宽度，默认 1152；fullBleed 页面不受限制。 */
  maxWidth?: number
  /** 桌面与平板最左侧模块图标栏宽度，默认 56。 */
  railWidth?: number
  /** 桌面端二级导航栏宽度，默认 260。 */
  navWidth?: number
  /** 设置页二级导航栏宽度，未传时沿用 navWidth。 */
  settingsNavWidth?: number
  /** 顶栏基准高度（像素），默认 52，写入 --tn-ws-header。 */
  headerHeight?: number
  /** 是否在桌面设置页二级导航顶部显示搜索框，默认 false。 */
  settingsSearch?: boolean
  /** 平板/窄屏抽屉模式的媒体查询，默认 "(max-width: 63.99em)"。 */
  compactQuery?: string | false
  /** 手机端底部导航模式的媒体查询，默认 "(max-width: 47.99em)"；传 false 关闭底部导航模式。 */
  mobileQuery?: string | false
  /** 手机端底部导航栏最大槽位数（含最右侧“我的/更多”），默认 5，范围 3–5。 */
  mobileMaxTabs?: number
  /** 进入详情子路由或设置子页时是否自动隐藏手机底部导航栏，默认 true。 */
  mobileAutoHideOnDetail?: boolean
  /** 自定义手机端底部最右侧“我的/更多”入口。 */
  mobileMore?: WorkspaceMoreTabOption
  /** 是否自动设置浏览器标签标题，默认 true。 */
  documentTitle?: boolean
  /** 浏览器标签标题前缀计数及 PWA 未读角标。 */
  titleBadge?: number
  /** 布局最顶部的通栏横幅（例如代为登录、离线、安装提示）。 */
  banner?: ReactNode
  /** 页面内容；默认渲染子路由。 */
  children?: ReactNode
}

/** NavSection 的选项。 */
export interface NavSectionProps {
  /** 分组标题。 */
  title: ReactNode
  /** 标题行右侧独立操作按钮。 */
  action?: ReactNode
  /** 是否允许折叠，默认 false。 */
  collapsible?: boolean
  /** 允许折叠时是否默认展开，默认 true。 */
  defaultOpened?: boolean
  /** 持久化键：传入时按账号记住折叠状态。 */
  storeKey?: string
  children: ReactNode
}

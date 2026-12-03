import type { Plugin } from "vite"

/** PWA 清单中的图标条目。 */
export interface PwaIcon {
  /** 图标地址：相对路径自动拼到 tenon.base 之后，以 / 或 http(s):// 开头时原样保留。 */
  src: string
  /** 图标尺寸，例如 "192x192"、"512x512" 或 "any"。 */
  sizes?: string
  /** MIME 类型，例如 "image/png"；省略时按扩展名自动推导。 */
  type?: string
  /** 图标用途，例如 "any"、"maskable" 或 "any maskable"。 */
  purpose?: string
}

/** PWA 清单中的快捷入口条目（桌面右键 Dock 与移动端长按桌面图标菜单）。 */
export interface PwaShortcut {
  /** 快捷入口显示名称。 */
  name: string
  /** 空间受限时显示的短名称。 */
  shortName?: string
  /** 快捷入口描述。 */
  description?: string
  /** 目标跳转地址：相对路径自动拼到 tenon.base 之后，以 / 或 http(s):// 开头时原样保留。 */
  url: string
  /** 快捷入口图标列表。 */
  icons?: PwaIcon[]
}

/** PWA 启动窗口实例模式（launch_handler.client_mode）。 */
export type PwaLaunchClientMode = "auto" | "focus-existing" | "navigate-existing" | "navigate-new"

/** PWA 启动窗口复用策略。 */
export interface PwaLaunchHandler {
  /** 客户端匹配与聚焦模式，可传单个值或按优先级排列的数组。 */
  clientMode: PwaLaunchClientMode | PwaLaunchClientMode[]
}

/** 断网导航兜底页文案配置。 */
export interface PwaOfflineFallbackOptions {
  /** 兜底页标题，默认取 pwa.name。 */
  title?: string
  /** 兜底页说明正文。 */
  message?: string
  /** 重新加载按钮文字。 */
  retryLabel?: string
}

/** 轻量 PWA 配置项（tenon({ pwa })）。 */
export interface PwaOptions {
  /** 应用完整名称（必填）。 */
  name: string
  /** 桌面与主屏图标下方显示的短名称；省略时使用 name。 */
  shortName?: string
  /** 应用描述。 */
  description?: string
  /** 默认语言标签，例如 "zh-CN"。 */
  lang?: string
  /** 清单唯一标识；默认取 scope。 */
  id?: string
  /** 启动地址；默认取 tenon.base。相对路径会拼到 tenon.base 之后。 */
  startUrl?: string
  /** PWA 控制的作用域，必须以 / 开头；默认取 tenon.base。 */
  scope?: string
  /** 窗口展示模式；默认 "standalone"。 */
  display?: "standalone" | "minimal-ui" | "fullscreen" | "browser"
  /** 亮色模式与默认的系统标题栏、状态栏主题色。 */
  themeColor?: string
  /** 暗色模式初始系统标题栏与状态栏主题色。 */
  themeColorDark?: string
  /** 启动过渡背景色。 */
  backgroundColor?: string
  /** 应用图标列表。 */
  icons?: PwaIcon[]
  /** 桌面 Dock 与移动端主屏图标快捷入口。 */
  shortcuts?: PwaShortcut[]
  /** 窗口启动复用策略，例如 { clientMode: ["focus-existing", "auto"] }。 */
  launchHandler?: PwaLaunchHandler
  /** 仅在页面导航请求（navigate）网络失败时返回内联离线页，默认 false。 */
  offlineFallback?: boolean | PwaOfflineFallbackOptions
  /** iOS 添加到主屏幕使用的图标地址；省略时从 icons 中自动挑选 PNG 图标。 */
  appleTouchIcon?: string
  /** 是否生成极简 sw.js（负责通知点击导航，可选开启断网导航兜底页）；默认 true。 */
  serviceWorker?: boolean
}

/** Service Worker 点击通知后向已打开页面发送路由跳转消息的事件名。 */
export const PWA_NAVIGATE_EVENT: "tenon:navigate"

/** 轻量 PWA Vite 插件：在构建与开发时提供 manifest.webmanifest 与极简 sw.js，并注入环境变量。 */
export function pwaPlugin(options: PwaOptions): Plugin

/** 生成极简 Service Worker 源码，处理生命周期激活、推送通知及可选的导航断网内联兜底页。 */
export function serviceWorkerSource(
  scope?: string,
  options?: { offlineFallback?: boolean | PwaOfflineFallbackOptions; name?: string; lang?: string },
): string

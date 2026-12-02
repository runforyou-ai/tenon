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
  /** 系统标题栏与状态栏主题色。 */
  themeColor?: string
  /** 启动过渡背景色。 */
  backgroundColor?: string
  /** 应用图标列表。 */
  icons?: PwaIcon[]
  /** iOS 添加到主屏幕使用的图标地址；省略时从 icons 中自动挑选 PNG 图标。 */
  appleTouchIcon?: string
  /** 是否生成极简 sw.js（仅负责通知点击导航，不拦截网络缓存）；默认 true。 */
  serviceWorker?: boolean
}

/** Service Worker 点击通知后向已打开页面发送路由跳转消息的事件名。 */
export const PWA_NAVIGATE_EVENT: "tenon:navigate"

/** 轻量 PWA Vite 插件：在构建与开发时提供 manifest.webmanifest 与极简 sw.js，并注入环境变量。 */
export function pwaPlugin(options: PwaOptions): Plugin

/** 生成不拦截缓存的极简 Service Worker 源码，仅处理生命周期激活与 notificationclick 跳转。 */
export function serviceWorkerSource(scope?: string): string

// 轻量 PWA 支持：清单与图标头信息、极简 Service Worker 绑定与点击通知导航、应用图标未读角标同步，以及系统通知发送。

import { host } from "@tenon/host"
import { useEffect, useRef } from "react"
import { type App, onAppDispose } from "./app"

declare global {
  interface ImportMetaEnv {
    /** PWA 清单地址，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_MANIFEST_URL?: string
    /** 极简 Service Worker 脚本地址，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_SW_URL?: string
    /** PWA 作用域，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_SCOPE?: string
    /** PWA 主题色，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_THEME_COLOR?: string
    /** iOS 主屏图标地址，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_APPLE_ICON?: string
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv
  }
}

/** Service Worker 点击通知后向页面发送路由跳转消息的事件名，同 @tenon/start/vite 的 PWA_NAVIGATE_EVENT。 */
export const PWA_NAVIGATE_EVENT = "tenon:navigate"

interface BadgeNavigator {
  setAppBadge?: (count?: number) => Promise<void>
  clearAppBadge?: () => Promise<void>
}

/** pwaLinks 的选项。未传入时默认读取 @tenon/start/vite 注入的环境变量。 */
export interface PwaLinksOptions {
  manifestUrl?: string
  appleTouchIcon?: string
}

/** pwaMeta 的选项。未传入时默认读取 @tenon/start/vite 注入的环境变量。 */
export interface PwaMetaOptions {
  themeColor?: string
}

/** bindPWA 的选项。 */
export interface BindPwaOptions {
  /** Service Worker 脚本地址，默认取 import.meta.env.TENON_PWA_SW_URL。 */
  swUrl?: string
  /** Service Worker 作用域，默认取 import.meta.env.TENON_PWA_SCOPE。 */
  scope?: string
}

/** 系统通知内容。 */
export interface AppNotification {
  title: string
  body?: string
  /** 点击通知后要跳转的站内路径，例如 /app/acme/inbox/123。 */
  path?: string
  tag?: string
  icon?: string
  /** 非 Service Worker 桌面通知回退场景下的点击回调；不设置时按 path 跳转。 */
  onClick?: () => void
}

/** 判断 path 是否为同源站内路径，屏蔽协议相对 URL（//evil.com）和外部地址。 */
function isSafeInternalPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//")
}

/** 返回写入根路由 head.links 的 PWA 链接标签（manifest 与 apple-touch-icon）。 */
export function pwaLinks(options: PwaLinksOptions = {}): { rel: string; href: string }[] {
  const manifestUrl = options.manifestUrl ?? import.meta.env?.TENON_PWA_MANIFEST_URL
  const appleTouchIcon = options.appleTouchIcon ?? import.meta.env?.TENON_PWA_APPLE_ICON
  const links: { rel: string; href: string }[] = []
  if (manifestUrl) links.push({ rel: "manifest", href: manifestUrl })
  if (appleTouchIcon) links.push({ rel: "apple-touch-icon", href: appleTouchIcon })
  return links
}

/** 返回写入根路由 head.meta 的 PWA 元标签（theme-color）。 */
export function pwaMeta(options: PwaMetaOptions = {}): { name: string; content: string }[] {
  const themeColor = options.themeColor ?? import.meta.env?.TENON_PWA_THEME_COLOR
  return themeColor ? [{ name: "theme-color", content: themeColor }] : []
}

/**
 * 同步未读角标到宿主窗口（Electron Dock/任务栏）或浏览器 PWA 图标（Badging API）；
 * count 小于等于 0 或非有限数字时清除角标。
 */
export async function setAppBadge(count: number | undefined): Promise<void> {
  const n = count !== undefined && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  const desktop = host()
  if (desktop?.badge) {
    await desktop.badge(n)
    return
  }
  if (typeof navigator === "undefined") return
  const nav = navigator as Navigator & BadgeNavigator
  if (n > 0) {
    await nav.setAppBadge?.(n)
  } else {
    await nav.clearAppBadge?.()
  }
}

/**
 * 把未读数同步到桌面宿主与应用图标角标；count 为 undefined 时不改动当前角标，
 * 已同步过的组件卸载时自动清零。
 */
export function useAppBadge(count: number | undefined): void {
  const activeRef = useRef(false)

  useEffect(() => {
    if (count === undefined) return
    activeRef.current = true
    void setAppBadge(count).catch(() => {})
  }, [count])

  useEffect(
    () => () => {
      if (activeRef.current) {
        activeRef.current = false
        void setAppBadge(0).catch(() => {})
      }
    },
    [],
  )
}

/**
 * 在浏览器环境中注册极简 Service Worker，并监听通知点击回传的 tenon:navigate 消息以跳转路由。
 * 运行在桌面宿主（host() 存在）或未配置 swUrl 时自动跳过，应用销毁时自动移除监听。
 */
export function bindPWA(app: App, options: BindPwaOptions = {}): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("serviceWorker" in navigator) || host()) {
    return () => {}
  }
  const swUrl = options.swUrl ?? import.meta.env?.TENON_PWA_SW_URL
  if (!swUrl) return () => {}
  const scope = options.scope ?? import.meta.env?.TENON_PWA_SCOPE
  const sw = navigator.serviceWorker
  let disposed = false

  const onMessage = (event: MessageEvent) => {
    if (disposed || !event.data || typeof event.data !== "object") return
    const payload = event.data as { type?: unknown; path?: unknown }
    if (payload.type !== PWA_NAVIGATE_EVENT || typeof payload.path !== "string") return
    if (!isSafeInternalPath(payload.path)) return
    void app.router.history.push(payload.path)
  }

  sw.addEventListener("message", onMessage)
  void sw.register(swUrl, scope ? { scope } : undefined).catch((err) => {
    console.warn("register service worker failed", err)
  })

  const stop = () => {
    if (disposed) return
    disposed = true
    sw.removeEventListener("message", onMessage)
  }
  onAppDispose(app, stop)
  return stop
}

/**
 * 发送系统通知：运行在桌面宿主时调用 host().notify；浏览器与 PWA 中在已授权时优先经由
 * Service Worker 展示（支持后台点击跳转 path），无活跃 Service Worker 时回退到 new Notification。
 */
export async function showNotification(notification: AppNotification): Promise<boolean> {
  const desktop = host()
  if (desktop?.notify) {
    await desktop.notify({ title: notification.title, body: notification.body, path: notification.path })
    return true
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") {
    return false
  }
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    try {
      const registration = await navigator.serviceWorker.getRegistration()
      if (registration?.showNotification) {
        await registration.showNotification(notification.title, {
          body: notification.body,
          tag: notification.tag,
          icon: notification.icon,
          data: notification.path ? { path: notification.path } : undefined,
        })
        return true
      }
    } catch {
      // 回退到页面内 Notification
    }
  }
  const n = new Notification(notification.title, {
    body: notification.body,
    tag: notification.tag,
    icon: notification.icon,
  })
  n.onclick = () => {
    if (typeof window !== "undefined") window.focus()
    n.close()
    if (notification.onClick) {
      notification.onClick()
    } else if (notification.path && isSafeInternalPath(notification.path) && typeof window !== "undefined") {
      window.location.assign(notification.path)
    }
  }
  return true
}

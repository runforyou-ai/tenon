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
    /** PWA 暗色模式初始主题色，由 @tenon/start/vite 的 pwa 插件注入。 */
    readonly TENON_PWA_THEME_COLOR_DARK?: string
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
  /** 亮色模式或默认系统标题栏、状态栏主题色。 */
  themeColor?: string
  /** 暗色模式初始系统标题栏、状态栏主题色；与 themeColor 同时提供时分别带上 prefers-color-scheme 媒体查询。 */
  themeColorDark?: string
}

/** 浏览器 head 中的 theme-color 元标签条目。 */
export interface PwaThemeMeta {
  name: string
  content: string
  media?: string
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

/** 返回写入根路由 head.meta 的 PWA 元标签（theme-color；同时配置暗色主题色时输出明暗双标签避免冷启动闪白）。 */
export function pwaMeta(options: PwaMetaOptions = {}): PwaThemeMeta[] {
  const themeColor = options.themeColor ?? import.meta.env?.TENON_PWA_THEME_COLOR
  const themeColorDark = options.themeColorDark ?? import.meta.env?.TENON_PWA_THEME_COLOR_DARK
  if (themeColor && themeColorDark) {
    return [
      { name: "theme-color", content: themeColor, media: "(prefers-color-scheme: light)" },
      { name: "theme-color", content: themeColorDark, media: "(prefers-color-scheme: dark)" },
    ]
  }
  if (themeColor) {
    return [{ name: "theme-color", content: themeColor }]
  }
  if (themeColorDark) {
    return [{ name: "theme-color", content: themeColorDark, media: "(prefers-color-scheme: dark)" }]
  }
  return []
}

/** 运行时同步唯一的 theme-color 元标签并移除初始静态 media 属性，使应用内手动切换配色时状态栏即时跟随。 */
export function syncThemeColor(color: string): void {
  if (typeof document === "undefined" || !color) return
  const existing = document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  let target = existing[0]
  for (let i = 1; i < existing.length; i++) {
    existing[i]?.remove()
  }
  if (!target) {
    target = document.createElement("meta")
    target.name = "theme-color"
    document.head.appendChild(target)
  }
  target.removeAttribute("media")
  target.content = color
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

/** 浏览器推送订阅信息，格式与服务端 push/webpush.Subscription 一致。 */
export interface WebPushSubscription {
  endpoint: string
  keys: {
    p256dh: string
    auth: string
  }
}

/** 报告当前环境是否支持浏览器 Web Push（非桌面宿主、支持 ServiceWorker / PushManager / Notification）。 */
export function isWebPushSupported(): boolean {
  if (host()) return false
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined"
  )
}

function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4)
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/")
  const raw = atob(base64)
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i)
  }
  return out
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function toWebPushSubscription(sub: PushSubscription): WebPushSubscription {
  const json = sub.toJSON()
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("@tenon/ui: PushSubscription missing endpoint or keys")
  }
  return {
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  }
}

/** 读取当前浏览器的活跃 PushSubscription；不支持或未订阅时返回 null。 */
export async function getWebPushSubscription(): Promise<WebPushSubscription | null> {
  if (!isWebPushSupported()) return null
  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  if (!existing) return null
  return toWebPushSubscription(existing)
}

/** 请求通知权限（如尚未授权）并用 VAPID 公钥向浏览器注册 Web Push 订阅；VAPID 公钥变更时自动重建订阅。 */
export async function subscribeWebPush(vapidPublicKey: string): Promise<WebPushSubscription | null> {
  if (!isWebPushSupported()) return null
  const targetKey = urlBase64ToUint8Array(vapidPublicKey)
  if (Notification.permission === "default") {
    const perm = await Notification.requestPermission()
    if (perm !== "granted") return null
  } else if (Notification.permission !== "granted") {
    return null
  }
  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  if (existing) {
    const currentKey = existing.options?.applicationServerKey
    if (currentKey && uint8ArraysEqual(new Uint8Array(currentKey), targetKey)) {
      return toWebPushSubscription(existing)
    }
    await existing.unsubscribe()
  }
  const created = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: targetKey,
  })
  return toWebPushSubscription(created)
}

/** 取消当前浏览器的 PushSubscription，并返回取消前的订阅信息以便通知服务端注销。 */
export async function unsubscribeWebPush(): Promise<WebPushSubscription | null> {
  if (!isWebPushSupported()) return null
  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  if (!existing) return null
  const info = toWebPushSubscription(existing)
  await existing.unsubscribe()
  return info
}

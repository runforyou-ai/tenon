import { afterEach, describe, expect, it, vi } from "vitest"
import type { App } from "./app"
import { bindPWA, PWA_NAVIGATE_EVENT, pwaLinks, pwaMeta, setAppBadge, showNotification } from "./pwa"

function createSwBus() {
  const listeners = new Map<string, Set<(event: MessageEvent) => void>>()
  return {
    addEventListener(type: string, fn: (event: MessageEvent) => void) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener(type: string, fn: (event: MessageEvent) => void) {
      listeners.get(type)?.delete(fn)
    },
    emit(type: string, data: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ data } as MessageEvent)
      }
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

describe("pwa", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("pwaLinks 与 pwaMeta 按传入选项返回 head 链接与主题色", () => {
    expect(pwaLinks({ manifestUrl: "/app/manifest.webmanifest", appleTouchIcon: "/app/icon.png" })).toEqual([
      { rel: "manifest", href: "/app/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/app/icon.png" },
    ])
    expect(pwaLinks({ manifestUrl: "", appleTouchIcon: "" })).toEqual([])
    expect(pwaMeta({ themeColor: "#112233" })).toEqual([{ name: "theme-color", content: "#112233" }])
    expect(pwaMeta({ themeColor: "" })).toEqual([])
  })

  it("setAppBadge 优先同步桌面宿主，否则调用浏览器 Badging API", async () => {
    const hostBadge = vi.fn(async () => {})
    vi.stubGlobal("tenonHost", { badge: hostBadge })
    await setAppBadge(3.8)
    await setAppBadge(-1)
    expect(hostBadge).toHaveBeenNthCalledWith(1, 3)
    expect(hostBadge).toHaveBeenNthCalledWith(2, 0)

    vi.unstubAllGlobals()
    const setAppBadgeMock = vi.fn(async () => {})
    const clearAppBadgeMock = vi.fn(async () => {})
    vi.stubGlobal("navigator", {
      setAppBadge: setAppBadgeMock,
      clearAppBadge: clearAppBadgeMock,
    })
    await setAppBadge(5)
    await setAppBadge(0)
    expect(setAppBadgeMock).toHaveBeenCalledWith(5)
    expect(clearAppBadgeMock).toHaveBeenCalledTimes(1)
  })

  it("bindPWA 在宿主中跳过，在浏览器中注册 SW 并安全处理 tenon:navigate 与卸载清理", () => {
    const bus = createSwBus()
    const register = vi.fn(async () => ({}))
    vi.stubGlobal("window", {})
    vi.stubGlobal("navigator", {
      serviceWorker: {
        register,
        addEventListener: bus.addEventListener,
        removeEventListener: bus.removeEventListener,
      },
    })

    const push = vi.fn()
    const fakeApp = { router: { history: { push } }, dispose: () => {} } as unknown as App

    vi.stubGlobal("tenonHost", {})
    const stopHost = bindPWA(fakeApp, { swUrl: "/app/sw.js", scope: "/app/" })
    stopHost()
    expect(register).not.toHaveBeenCalled()

    vi.stubGlobal("tenonHost", undefined)
    const stop = bindPWA(fakeApp, { swUrl: "/app/sw.js", scope: "/app/" })
    expect(register).toHaveBeenCalledWith("/app/sw.js", { scope: "/app/" })
    expect(bus.count("message")).toBe(1)

    bus.emit("message", { type: PWA_NAVIGATE_EVENT, path: "/acme/inbox/42" })
    bus.emit("message", { type: PWA_NAVIGATE_EVENT, path: "//evil.example.com" })
    bus.emit("message", { type: "other", path: "/ignored" })
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith("/acme/inbox/42")

    stop()
    expect(bus.count("message")).toBe(0)
    bus.emit("message", { type: PWA_NAVIGATE_EVENT, path: "/acme/inbox/99" })
    expect(push).toHaveBeenCalledTimes(1)
  })

  it("showNotification 按宿主、SW 注册、页面 Notification 顺序发送，未授权时返回 false", async () => {
    const hostNotify = vi.fn(async () => {})
    vi.stubGlobal("tenonHost", { notify: hostNotify })
    expect(await showNotification({ title: "新消息", body: "你好", path: "/inbox/1" })).toBe(true)
    expect(hostNotify).toHaveBeenCalledWith({ title: "新消息", body: "你好", path: "/inbox/1" })

    vi.stubGlobal("tenonHost", undefined)
    vi.stubGlobal("Notification", { permission: "denied" })
    expect(await showNotification({ title: "新消息" })).toBe(false)

    const swShow = vi.fn(async () => {})
    const ctorCalls: { title: string; opts: NotificationOptions }[] = []
    class FakeNotification {
      static permission: NotificationPermission = "granted"
      onclick: (() => void) | null = null
      close = vi.fn()
      constructor(title: string, opts: NotificationOptions = {}) {
        ctorCalls.push({ title, opts })
      }
    }
    vi.stubGlobal("Notification", FakeNotification)
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: vi.fn(async () => ({ showNotification: swShow })),
      },
    })

    expect(await showNotification({ title: "SW 通知", body: "内容", path: "/inbox/2", tag: "c2" })).toBe(true)
    expect(swShow).toHaveBeenCalledWith("SW 通知", {
      body: "内容",
      tag: "c2",
      icon: undefined,
      data: { path: "/inbox/2" },
    })
    expect(ctorCalls).toHaveLength(0)

    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: vi.fn(async () => undefined),
      },
    })
    expect(await showNotification({ title: "页面通知", body: "内容" })).toBe(true)
    expect(ctorCalls).toHaveLength(1)
    expect(ctorCalls[0]).toEqual({ title: "页面通知", opts: { body: "内容", tag: undefined, icon: undefined } })
  })
})

// PWA 与移动端视口和指针状态：实时同步可视视口高度与软键盘占用高度到 CSS 变量，提供粗指针媒体查询订阅。

import { useEffect, useSyncExternalStore } from "react"

const KEYBOARD_THRESHOLD_PX = 80
const COARSE_POINTER_QUERY = "(pointer: coarse)"

/** 根据窗口高度与 visualViewport 指标计算近似软键盘占用高度（像素），忽略双指缩放与低于阈值的地址栏伸缩。 */
export function computeKeyboardHeight(innerHeight: number, visualHeight: number, scale = 1): number {
  if (scale > 1.01) return 0
  const raw = innerHeight - visualHeight
  return raw >= KEYBOARD_THRESHOLD_PX ? Math.round(raw) : 0
}

/** 订阅 window.visualViewport 变化并同步 --tn-vh、--tn-vv-top、--tn-kb-height 与 data-tn-keyboard-open，返回清理函数。 */
export function installViewportMetrics(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {}
  }

  const root = document.documentElement
  const vv = window.visualViewport
  let rafId = 0
  let settleTimer = 0

  const sync = () => {
    const height = vv ? vv.height : window.innerHeight
    const vvTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0
    const kb = vv ? computeKeyboardHeight(window.innerHeight, vv.height, vv.scale) : 0
    root.style.setProperty("--tn-vh", `${Math.round(height)}px`)
    root.style.setProperty("--tn-vv-top", `${vvTop}px`)
    root.style.setProperty("--tn-kb-height", `${kb}px`)
    if (kb > 0) {
      root.dataset.tnKeyboardOpen = "true"
    } else {
      delete root.dataset.tnKeyboardOpen
      if (document.querySelector(".tn-ws-shell[data-mobile]") && window.scrollY !== 0) {
        window.scrollTo(0, 0)
      }
    }
  }

  const scheduleSettleSync = () => {
    if (rafId) window.cancelAnimationFrame(rafId)
    if (settleTimer) window.clearTimeout(settleTimer)
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      sync()
    })
    settleTimer = window.setTimeout(() => {
      settleTimer = 0
      sync()
    }, 150)
  }

  sync()
  vv?.addEventListener("resize", sync)
  vv?.addEventListener("scroll", sync)
  window.addEventListener("resize", sync)
  window.addEventListener("orientationchange", sync)
  document.addEventListener("focusin", scheduleSettleSync)
  document.addEventListener("focusout", scheduleSettleSync)

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId)
    if (settleTimer) window.clearTimeout(settleTimer)
    vv?.removeEventListener("resize", sync)
    vv?.removeEventListener("scroll", sync)
    window.removeEventListener("resize", sync)
    window.removeEventListener("orientationchange", sync)
    document.removeEventListener("focusin", scheduleSettleSync)
    document.removeEventListener("focusout", scheduleSettleSync)
    root.style.removeProperty("--tn-vh")
    root.style.removeProperty("--tn-vv-top")
    root.style.removeProperty("--tn-kb-height")
    delete root.dataset.tnKeyboardOpen
  }
}

/** ViewportSync 在 UIProvider 根部挂载视口指标同步，不渲染任何 DOM。 */
export function ViewportSync(): null {
  useEffect(() => installViewportMetrics(), [])
  return null
}

/** 订阅媒体查询匹配状态；传入 false 时始终返回 false，服务端渲染回退为 false。 */
export function useViewportMatch(query: string | false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (!query || typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {}
      const mql = window.matchMedia(query)
      mql.addEventListener("change", onChange)
      return () => mql.removeEventListener("change", onChange)
    },
    () =>
      query && typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(query).matches
        : false,
    () => false,
  )
}

/** 判断当前设备主输入指针是否为触屏粗指针。 */
export function useCoarsePointer(): boolean {
  return useViewportMatch(COARSE_POINTER_QUERY)
}

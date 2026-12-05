// 移动端浮层返回键拦截：打开浮层时压入同 URL 的历史哨兵，按浏览器/手机返回键仅关闭浮层而不离开当前页面。

import { useEffect, useRef } from "react"

/** 写入 history.state 的哨兵键名，用于区分浮层哨兵与路由状态。 */
export const BACK_DISMISS_STATE_KEY = "__tnBackDismiss"

let nextSentinelId = 1
let pendingBackTimer: ReturnType<typeof setTimeout> | null = null
let pendingBackSentinelId: number | null = null

/** 读取当前 history.state 中的浮层哨兵编号。 */
function currentSentinelId(): number | null {
  if (typeof window === "undefined") return null
  const state = window.history?.state
  if (state && typeof state === "object" && BACK_DISMISS_STATE_KEY in state) {
    const val = (state as Record<string, unknown>)[BACK_DISMISS_STATE_KEY]
    return typeof val === "number" ? val : null
  }
  return null
}

/** 构造携带新哨兵编号的历史状态，完整保留路由器原有 state 字段。 */
function buildSentinelState(sentinelId: number): Record<string, unknown> {
  const prev = window.history.state
  const base = prev && typeof prev === "object" ? (prev as Record<string, unknown>) : {}
  return { ...base, [BACK_DISMISS_STATE_KEY]: sentinelId }
}

/** 取消尚未执行的哨兵清理任务，供连续切换浮层时原地复用历史条目。 */
function cancelPendingBack(): boolean {
  if (pendingBackTimer === null) return false
  clearTimeout(pendingBackTimer)
  pendingBackTimer = null
  pendingBackSentinelId = null
  return true
}

/** 延迟清理主动关闭浮层遗留的哨兵条目，避开同帧切换浮层或路由导航竞态。 */
function scheduleBackCleanup(sentinelId: number): void {
  cancelPendingBack()
  pendingBackSentinelId = sentinelId
  pendingBackTimer = setTimeout(() => {
    const targetId = pendingBackSentinelId
    pendingBackTimer = null
    pendingBackSentinelId = null
    if (targetId !== null && currentSentinelId() === targetId) {
      window.history.back()
    }
  }, 0)
}

/**
 * 为打开中的移动端浮层登记一条同 URL 历史哨兵，返回关闭时的释放函数：
 * - 若刚关闭另一个浮层则原地 replaceState 复用，不产生多余历史记录；
 * - 按返回键消费哨兵后仅触发 onDismiss，停留在当前页面；
 * - 主动调用释放函数时延迟回退清理哨兵；若因路由跳转已覆盖栈顶则跳过回退。
 */
export function acquireBackDismiss(onDismiss: () => void): () => void {
  if (typeof window === "undefined" || typeof window.history?.pushState !== "function") {
    return () => {}
  }

  const sentinelId = nextSentinelId++
  const reused = cancelPendingBack() && currentSentinelId() !== null
  const nextState = buildSentinelState(sentinelId)
  if (reused) {
    window.history.replaceState(nextState, "", window.location.href)
  } else {
    window.history.pushState(nextState, "", window.location.href)
  }

  let dismissedByPop = false
  const onPopState = () => {
    if (currentSentinelId() === sentinelId) return
    dismissedByPop = true
    onDismiss()
  }

  window.addEventListener("popstate", onPopState)
  return () => {
    window.removeEventListener("popstate", onPopState)
    if (!dismissedByPop && currentSentinelId() === sentinelId) {
      scheduleBackCleanup(sentinelId)
    }
  }
}

/**
 * React Hook 封装：浮层打开期间拦截移动端返回键/左滑手势以关闭当前浮层；
 * rearmKey 变化时（例如子菜单退回上一级但浮层仍打开）重新武装哨兵。
 */
export function useBackDismiss(opened: boolean, onDismiss: () => void, rearmKey?: number | string): void {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss

  useEffect(() => {
    void rearmKey
    if (!opened) return
    return acquireBackDismiss(() => onDismissRef.current())
  }, [opened, rearmKey])
}

// 零入侵上下文菜单节点注册表：以 WeakMap 将 DOM 节点映射到上下文解析函数，卸载时自动回收。

import { type RefCallback, useCallback, useEffect, useRef } from "react"
import {
  type ContextMenuContribution,
  type ContextMenuResolver,
  type ContextMenuSnapshot,
  resolveContextMenuContribution,
} from "./model"

/** 节点上标记已启用触屏长按菜单的属性名，用于触屏端抑制原生选词冲突。 */
export const LONG_PRESS_ATTR = "data-tn-context-menu-longpress"

/** 同步节点上的触屏长按标记属性。 */
function syncLongPressAttr(element: HTMLElement, active: boolean): void {
  if (typeof element.setAttribute !== "function") return
  if (active) {
    element.setAttribute(LONG_PRESS_ATTR, "true")
  } else {
    element.removeAttribute(LONG_PRESS_ATTR)
  }
}

/** useContextMenu 与 registerContextMenu 的配置项。 */
export interface UseContextMenuOptions {
  /** 是否启用上下文菜单解析器，默认 true。 */
  enabled?: boolean
  /** 触屏端是否响应长按弹出上下文菜单，设为 false 时保留浏览器原生选词，默认 true。 */
  longPress?: boolean
}

interface RegisteredEntry {
  resolver: ContextMenuResolver
  isEnabled: () => boolean
  allowsLongPress: () => boolean
}

const resolvers = new WeakMap<HTMLElement, RegisteredEntry>()

function normalizeRegisterOptions(options: boolean | UseContextMenuOptions | undefined): {
  isEnabled: () => boolean
  allowsLongPress: () => boolean
} {
  if (typeof options === "boolean") {
    return { isEnabled: () => options, allowsLongPress: () => true }
  }
  const enabled = options?.enabled ?? true
  const longPress = options?.longPress ?? true
  return { isEnabled: () => enabled, allowsLongPress: () => longPress }
}

/** 为 DOM 节点注册上下文菜单解析器，返回注销函数。 */
export function registerContextMenu(
  element: HTMLElement,
  resolver: ContextMenuResolver,
  options?: boolean | UseContextMenuOptions,
): () => void {
  const normalized = normalizeRegisterOptions(options)
  const entry: RegisteredEntry = {
    resolver,
    isEnabled: normalized.isEnabled,
    allowsLongPress: normalized.allowsLongPress,
  }
  resolvers.set(element, entry)
  syncLongPressAttr(element, normalized.isEnabled() && normalized.allowsLongPress())
  return () => {
    if (resolvers.get(element) === entry) {
      resolvers.delete(element)
      syncLongPressAttr(element, false)
    }
  }
}

/**
 * 为任意 DOM 元素绑定上下文菜单解析器，返回稳定的 ref 回调。
 * 不额外包裹 DOM，内联 resolver 或开关变化时不会触发重新绑定；启用触屏长按时自动维护防选词冲突属性。
 */
export function useContextMenu<T extends HTMLElement = HTMLElement>(
  resolver: ContextMenuResolver | null | undefined,
  options: boolean | UseContextMenuOptions = true,
): RefCallback<T> {
  const enabled = typeof options === "boolean" ? options : (options.enabled ?? true)
  const longPress = typeof options === "boolean" ? true : (options.longPress ?? true)
  const resolverRef = useRef<ContextMenuResolver | null | undefined>(resolver)
  const enabledRef = useRef(enabled)
  const longPressRef = useRef(longPress)
  const nodeRef = useRef<T | null>(null)
  resolverRef.current = resolver
  enabledRef.current = enabled
  longPressRef.current = longPress

  const activeLongPress = enabled && longPress && Boolean(resolver)

  useEffect(() => {
    if (nodeRef.current) {
      syncLongPressAttr(nodeRef.current, activeLongPress)
    }
  }, [activeLongPress])

  const cleanupRef = useRef<(() => void) | null>(null)
  const stableEntryRef = useRef<RegisteredEntry>({
    resolver: (snapshot) => {
      if (!enabledRef.current || !resolverRef.current) return null
      return resolverRef.current(snapshot)
    },
    isEnabled: () => enabledRef.current && Boolean(resolverRef.current),
    allowsLongPress: () => longPressRef.current,
  })

  return useCallback((node: T | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    nodeRef.current = node
    if (node) {
      const entry = stableEntryRef.current
      resolvers.set(node, entry)
      syncLongPressAttr(node, entry.isEnabled() && entry.allowsLongPress())
      cleanupRef.current = () => {
        if (resolvers.get(node) === entry) {
          resolvers.delete(node)
          syncLongPressAttr(node, false)
        }
      }
    }
  }, [])
}

/** 采集结果：按最内层到最外层排列的业务贡献、应高亮的语义主体及是否保留内置原语。 */
export interface CollectedContextMenu {
  contributions: ContextMenuContribution[]
  highlightTarget: HTMLElement | null
  includePrimitives: boolean
}

/** 沿事件冒泡路径（从最深命中元素向上到根元素）采集全部已注册的上下文菜单贡献。 */
export function collectContextMenuFromPath(
  path: readonly EventTarget[],
  snapshot: ContextMenuSnapshot,
): CollectedContextMenu {
  const contributions: ContextMenuContribution[] = []
  let highlightTarget: HTMLElement | null = null
  let highlightDecided = false
  let includePrimitives = true

  for (const node of path) {
    if (typeof HTMLElement === "undefined" || !(node instanceof HTMLElement)) continue
    const entry = resolvers.get(node)
    if (!entry?.isEnabled()) continue
    const contribution = resolveContextMenuContribution(entry.resolver(snapshot), node)
    if (!contribution) continue
    contributions.push(contribution)
    if (!highlightDecided) {
      highlightTarget = contribution.highlightTarget ?? null
      highlightDecided = true
    }
    if (contribution.primitives === false) {
      includePrimitives = false
    }
    if (contribution.mode === "replace") break
  }

  return { contributions, highlightTarget, includePrimitives }
}

/** 判断事件冒泡路径上是否存在已注册上下文菜单的节点。 */
export function hasRegisteredContextMenu(path: readonly EventTarget[]): boolean {
  if (typeof HTMLElement === "undefined") return false
  for (const node of path) {
    if (node instanceof HTMLElement) {
      const entry = resolvers.get(node)
      if (entry?.isEnabled()) return true
    }
  }
  return false
}

/** 查找事件冒泡路径上最内层启用了触屏长按手势的上下文菜单节点。 */
export function findLongPressContextMenuTarget(path: readonly EventTarget[]): HTMLElement | null {
  if (typeof HTMLElement === "undefined") return null
  for (const node of path) {
    if (node instanceof HTMLElement) {
      const entry = resolvers.get(node)
      if (entry?.isEnabled() && entry.allowsLongPress()) return node
    }
  }
  return null
}

/** 判断事件冒泡路径上是否存在启用了触屏长按手势的上下文菜单节点。 */
export function hasLongPressContextMenu(path: readonly EventTarget[]): boolean {
  return findLongPressContextMenuTarget(path) !== null
}

/** 根据目标元素构造从自身到根节点的祖先路径，用于在缺少 composedPath 时回退。 */
export function buildAncestorPath(target: HTMLElement | null): HTMLElement[] {
  const path: HTMLElement[] = []
  let cur = target
  while (cur) {
    path.push(cur)
    cur = cur.parentElement
  }
  return path
}

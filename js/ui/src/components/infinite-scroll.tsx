// 滚动触底分页加载原语：为基于游标分页（useInfiniteQuery）的长列表提供稳定的触底检测、
// 滚动容器上下文绑定、不满屏自动续拉以及底部加载/失败重试状态展示。

import { Box, Button, Center, Group, Loader, Text } from "@mantine/core"
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { useText } from "../i18n/i18n"
import { useDelayedLoading } from "./loading"

/** 默认提前触发下一页加载的底部预留像素距离。 */
export const DEFAULT_INFINITE_ROOT_MARGIN = 480

// undefined 表示不在 ScrollContainerProvider 内，null 表示容器元素尚未挂载。
const ScrollContainerContext = createContext<HTMLElement | null | undefined>(undefined)

/** 为子树提供所在滚动容器元素的上下文，供 InfiniteSentinel 等滚动原语自动绑定 root。 */
export function ScrollContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null // 滚动容器 DOM 元素
  children: ReactNode
}): ReactNode {
  return <ScrollContainerContext.Provider value={container}>{children}</ScrollContainerContext.Provider>
}

/** 读取上层 ScrollContainerProvider 提供的滚动容器元素；未处于 Provider 内时返回 undefined。 */
export function useScrollContainer(): HTMLElement | null | undefined {
  return useContext(ScrollContainerContext)
}

/** 将 rootMargin 配置规范化为 IntersectionObserver 接受的边距字符串。 */
export function formatRootMargin(margin?: number | string): string {
  if (margin === undefined) return `0px 0px ${DEFAULT_INFINITE_ROOT_MARGIN}px 0px`
  if (typeof margin === "number") return `0px 0px ${Math.max(0, Math.round(margin))}px 0px`
  return margin
}

/** 从 rootMargin 配置中提取底部像素预留距离，用于即时几何补齐检查。 */
export function parseBottomMarginPx(margin?: number | string): number {
  if (margin === undefined) return DEFAULT_INFINITE_ROOT_MARGIN
  if (typeof margin === "number") return Number.isFinite(margin) ? Math.max(0, Math.round(margin)) : 0
  const parts = margin.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 0
  const bottomToken = parts.length <= 2 ? parts[0] : parts[2]
  if (bottomToken === "0") return 0
  const matched = /^(-?\d+(?:\.\d+)?)px$/i.exec(bottomToken)
  if (!matched) return 0
  const parsed = Number.parseFloat(matched[1])
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0
}

/** 判断当前哨兵状态是否应触发加载下一页。 */
export function shouldTriggerLoadMore(state: {
  intersecting: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  disabled: boolean
}): boolean {
  return state.intersecting && state.hasNextPage && !state.isFetchingNextPage && !state.disabled
}

/** 矩形边界的最小集合，用于判定哨兵是否在滚动容器预加载范围内。 */
export interface SentinelRect {
  top: number // 顶部坐标
  bottom: number // 底部坐标
  width: number // 宽度
  height: number // 高度
}

/** 滚动容器视口边界的最小集合。 */
export interface RootRect {
  top: number // 顶部坐标
  bottom: number // 底部坐标
  height: number // 高度
}

/** 判断哨兵元素当前是否落在滚动容器底部预加载范围内，同时排除未挂载或隐藏的容器。 */
export function isSentinelWithinMargin(
  sentinelRect: SentinelRect,
  rootRect: RootRect,
  bottomMarginPx: number,
): boolean {
  if (rootRect.height <= 0) return false
  if (sentinelRect.width <= 0 && sentinelRect.height <= 0) return false
  return sentinelRect.top <= rootRect.bottom + bottomMarginPx && sentinelRect.bottom >= rootRect.top
}

/** 沿 DOM 树向上查找最近的纵向滚动容器元素，未找到时返回 null 以回退到浏览器视口。 */
export function findScrollContainer(el: HTMLElement): HTMLElement | null {
  if (typeof window === "undefined") return null
  let cur = el.parentElement
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const overflowY = window.getComputedStyle(cur).overflowY
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

/** 兼容 TanStack Query useInfiniteQuery 返回结构的最小查询接口。 */
export interface InfinitePageQuery {
  hasNextPage: boolean // 是否还有下一页
  isFetchingNextPage: boolean // 是否正在加载下一页
  isFetchNextPageError?: boolean // 最近一次加载下一页是否失败
  fetchNextPage: () => unknown // 触发加载下一页
}

/** useInfiniteScroll 的配置项。 */
export interface InfiniteScrollOptions {
  hasNextPage: boolean // 是否还有下一页
  isFetchingNextPage: boolean // 是否正在加载下一页
  disabled?: boolean // 是否暂停触发自动加载
  onLoadMore: () => unknown // 触底时的加载回调
  root?: HTMLElement | null | RefObject<HTMLElement | null> // 显式指定滚动容器，传 null 时使用视口
  rootMargin?: number | string // 提前触发加载的底部边距（像素数或 CSS margin 字符串），默认 240
  watchKey?: unknown // 列表变更信号（如条数），变化时复查是否仍未铺满可视区
}

type ResolvedScrollRoot = { ready: true; root: HTMLElement | null } | { ready: false; root: null }

/** 解析实际用于 IntersectionObserver 的滚动根元素，并指示容器节点是否已就绪。 */
function resolveScrollRoot(
  explicitRoot: InfiniteScrollOptions["root"],
  contextRoot: HTMLElement | null | undefined,
  target: HTMLElement,
): ResolvedScrollRoot {
  if (explicitRoot !== undefined) {
    if (explicitRoot === null) return { ready: true, root: null }
    if (typeof explicitRoot === "object" && "current" in explicitRoot) {
      return { ready: true, root: explicitRoot.current }
    }
    return { ready: true, root: explicitRoot }
  }
  if (contextRoot !== undefined) {
    if (contextRoot === null) return { ready: false, root: null }
    return { ready: true, root: contextRoot }
  }
  return { ready: true, root: findScrollContainer(target) }
}

/**
 * 监听底部哨兵元素进入滚动容器预加载区域并触发加载下一页。
 * 返回挂载到哨兵元素上的回调 ref，适合需要自定义底部状态的列表。
 */
export function useInfiniteScroll({
  hasNextPage,
  isFetchingNextPage,
  disabled = false,
  onLoadMore,
  root: explicitRoot,
  rootMargin,
  watchKey,
}: InfiniteScrollOptions): (node: HTMLElement | null) => void {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const contextRoot = useScrollContainer()
  const marginStr = formatRootMargin(rootMargin)
  const bottomMarginPx = parseBottomMarginPx(rootMargin)

  const latestRef = useRef({ hasNextPage, isFetchingNextPage, disabled, onLoadMore })
  latestRef.current = { hasNextPage, isFetchingNextPage, disabled, onLoadMore }
  const pendingRef = useRef(false)

  const trigger = useRef(() => {
    if (pendingRef.current) return
    pendingRef.current = true
    Promise.resolve(latestRef.current.onLoadMore()).finally(() => {
      pendingRef.current = false
    })
  }).current

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !target) return
    const resolved = resolveScrollRoot(explicitRoot, contextRoot, target)
    if (!resolved.ready) return

    const io = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => entry.isIntersecting)
        const cur = latestRef.current
        if (
          shouldTriggerLoadMore({
            intersecting,
            hasNextPage: cur.hasNextPage,
            isFetchingNextPage: cur.isFetchingNextPage,
            disabled: cur.disabled,
          })
        ) {
          trigger()
        }
      },
      { root: resolved.root, rootMargin: marginStr },
    )
    io.observe(target)
    return () => io.disconnect()
  }, [target, explicitRoot, contextRoot, marginStr, trigger])

  // biome-ignore lint/correctness/useExhaustiveDependencies: watchKey 变化时复查哨兵是否仍在预加载范围内
  useEffect(() => {
    if (!isFetchingNextPage) {
      pendingRef.current = false
    }
    if (!target || !hasNextPage || isFetchingNextPage || disabled) return
    const resolved = resolveScrollRoot(explicitRoot, contextRoot, target)
    if (!resolved.ready) return

    const sentinelRect = target.getBoundingClientRect()
    const rootRect: RootRect = resolved.root
      ? resolved.root.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight, height: window.innerHeight }
    if (isSentinelWithinMargin(sentinelRect, rootRect, bottomMarginPx)) {
      trigger()
    }
  }, [target, explicitRoot, contextRoot, hasNextPage, isFetchingNextPage, disabled, bottomMarginPx, watchKey, trigger])

  return setTarget
}

/** InfiniteSentinel 的属性。 */
export interface InfiniteSentinelProps {
  query: InfinitePageQuery // useInfiniteQuery 返回的分页查询对象
  root?: HTMLElement | null | RefObject<HTMLElement | null> // 显式指定滚动容器，传 null 时使用视口
  rootMargin?: number | string // 提前触发加载的底部边距（像素数或 CSS margin 字符串），默认 480
  disabled?: boolean // 是否暂停触发自动加载
  watchKey?: unknown // 列表变更信号（如条数），变化时复查是否仍未铺满可视区
  loadingDelayMs?: number // 进入底部加载态前的等待毫秒数，默认 150；传 0 时立即展示
  loadingMinMs?: number // 底部加载态展示后的最短停留毫秒数，默认 200
  errorLabel?: ReactNode // 下一页加载失败时的提示文案
  retryLabel?: ReactNode // 下一页加载失败时的重试按钮文案
  endMessage?: ReactNode // 没有更多数据时在底部展示的提示
  className?: string
  style?: CSSProperties
}

/**
 * 游标分页列表底部哨兵组件：自动绑定所在的 PaneBody（或最近滚动容器），
 * 在接近底部时提前加载下一页，并在加载中展示延迟防闪烁转圈、翻页失败时展示局部重试按钮。
 */
export function InfiniteSentinel({
  query,
  root,
  rootMargin,
  disabled = false,
  watchKey,
  loadingDelayMs,
  loadingMinMs,
  errorLabel,
  retryLabel,
  endMessage,
  className,
  style,
}: InfiniteSentinelProps): ReactNode {
  const t = useText()
  const fetchError = Boolean(query.isFetchNextPageError)
  const sentinelRef = useInfiniteScroll({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    disabled: disabled || fetchError,
    onLoadMore: query.fetchNextPage,
    root,
    rootMargin,
    watchKey,
  })
  const delayedLoading = useDelayedLoading(query.isFetchingNextPage, {
    delayMs: loadingDelayMs,
    minMs: loadingMinMs,
  })

  const showLoading = loadingDelayMs === 0 ? query.isFetchingNextPage : delayedLoading
  const showError = !showLoading && fetchError
  const showEnd = !showLoading && !showError && !query.hasNextPage && Boolean(endMessage)
  const hasContent = showLoading || showError || showEnd

  return (
    <Box
      ref={sentinelRef}
      className={className ? `tn-infinite-sentinel ${className}` : "tn-infinite-sentinel"}
      style={style}
      aria-hidden={!hasContent || undefined}
    >
      <div className="tn-infinite-panel" data-visible={hasContent || undefined}>
        <div className="tn-infinite-panel-inner">
          {showLoading ? (
            <Center p="sm">
              <Loader size="xs" />
            </Center>
          ) : showError ? (
            <Center p="sm">
              <Group gap="xs" wrap="nowrap">
                <Text size="xs" c="dimmed">
                  {errorLabel ?? t("tenon.common.load_failed")}
                </Text>
                <Button size="compact-xs" variant="light" onClick={() => void query.fetchNextPage()}>
                  {retryLabel ?? t("tenon.common.retry")}
                </Button>
              </Group>
            </Center>
          ) : showEnd ? (
            <Center p="sm">
              {typeof endMessage === "string" ? (
                <Text size="xs" c="dimmed">
                  {endMessage}
                </Text>
              ) : (
                endMessage
              )}
            </Center>
          ) : null}
        </div>
      </div>
    </Box>
  )
}

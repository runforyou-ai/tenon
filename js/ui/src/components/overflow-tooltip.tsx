// 容器级溢出悬浮提示：自动检测容器内被省略号截断的文本节点与超出宽度的单行输入控件，
// 在鼠标悬停时弹出轻量提示显示完整内容，鼠标移出或滚动时立即消失。

import { Box } from "@mantine/core"
import {
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { useCoarsePointer } from "../theme/viewport"

/** 浮层与目标元素之间的垂直间距（像素）。 */
const TOOLTIP_GAP = 6

/** 浮层与视口边缘的最小留白（像素）。 */
const VIEWPORT_PADDING = 8

/** 溢出判定的像素容差，吸收亚像素舍入误差。 */
const OVERFLOW_EPSILON = 1

/** 默认悬停展开延迟（毫秒），与主题中的 Tooltip.openDelay 一致。 */
const DEFAULT_OPEN_DELAY = 300

/** 跳过文本溢出检测的 input 类型。 */
const IGNORED_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "hidden",
  "password",
  "file",
  "range",
  "color",
  "submit",
  "button",
  "reset",
  "image",
])

/** 命中的溢出元素与完整文本。 */
export interface OverflowCandidate {
  /** 发生内容溢出的 DOM 元素。 */
  element: HTMLElement
  /** 悬浮提示中展示的完整文本。 */
  text: string
}

/** 悬浮提示的视口坐标（fixed 定位）。 */
export interface TooltipPosition {
  top: number
  left: number
}

/** useOverflowTooltip 的配置项。 */
export interface UseOverflowTooltipOptions {
  /** 是否启用溢出悬浮提示，默认 true。 */
  enabled?: boolean
  /** 鼠标悬停后展开提示的延迟（毫秒），默认 300。 */
  openDelay?: number
}

/** useOverflowTooltip 的返回值：挂载到容器节点的 ref、事件处理器与浮层节点。 */
export interface UseOverflowTooltipResult {
  ref: RefObject<HTMLDivElement | null>
  handlers: {
    onMouseOver: (e: MouseEvent<HTMLElement>) => void
    onMouseOut: (e: MouseEvent<HTMLElement>) => void
    onPointerDown: () => void
    onFocus: (e: FocusEvent<HTMLElement>) => void
  }
  portal: ReactNode
}

/** 判断 HTMLInputElement 是否展示单行文本且内容超出可视宽度。 */
function inspectInputOverflow(input: HTMLInputElement): OverflowCandidate | null {
  const type = (input.type || "text").toLowerCase()
  if (IGNORED_INPUT_TYPES.has(type)) return null
  if (input.hasAttribute("data-no-overflow-tooltip")) return null
  const value = input.value
  if (value.trim() === "") return null
  // 用户正在可编辑输入框中打字时跳过，避免浮层遮挡输入。
  if (typeof document !== "undefined" && document.activeElement === input && !input.readOnly) return null
  if (input.scrollWidth > input.clientWidth + OVERFLOW_EPSILON) {
    return { element: input, text: value }
  }
  return null
}

/** 判断元素是否启用了省略号裁切样式（单行截断或多行 line-clamp）。 */
function hasTruncationStyle(el: HTMLElement): boolean {
  if (el.hasAttribute("data-truncate") || el.hasAttribute("data-line-clamp")) return true
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false
  const style = window.getComputedStyle(el)
  const clippedX = style.overflowX === "hidden" || style.overflowX === "clip"
  if (clippedX && style.textOverflow === "ellipsis") return true
  const clamp = Number.parseInt(style.webkitLineClamp || "", 10)
  return Number.isFinite(clamp) && clamp > 0
}

/**
 * 从事件触发节点向上遍历至容器边界，查找最近的溢出元素及其完整文本。
 * 支持被省略号截断的文本元素、超出宽度的单行输入控件以及禁用态输入框的外层包装。
 */
export function findOverflowCandidate(target: EventTarget | null, boundary: HTMLElement): OverflowCandidate | null {
  let node: Node | null = target instanceof Node ? target : null
  while (node && node !== boundary) {
    if (node instanceof HTMLElement) {
      if (node.hasAttribute("data-no-overflow-tooltip")) return null

      if (node instanceof HTMLInputElement) {
        return inspectInputOverflow(node)
      }

      // 禁用态 input 自身不派发鼠标事件，鼠标落在 Mantine Input wrapper 上时检查内部禁用 input。
      if (node.classList.contains("mantine-Input-wrapper")) {
        const disabledInput = node.querySelector<HTMLInputElement>("input:disabled")
        if (disabledInput) {
          const hit = inspectInputOverflow(disabledInput)
          if (hit) return hit
        }
      }

      if (!node.hasAttribute("title") && hasTruncationStyle(node)) {
        const overflowed =
          node.scrollWidth > node.clientWidth + OVERFLOW_EPSILON ||
          node.scrollHeight > node.clientHeight + OVERFLOW_EPSILON
        if (overflowed) {
          const text = node.textContent?.trim() ?? ""
          if (text !== "") return { element: node, text }
        }
      }
    }
    node = node.parentNode
  }
  return null
}

/**
 * 计算悬浮提示在视口中的固定位置：默认在目标正上方居中，上方空间不足时翻转到正下方，
 * 水平方向限制在视口左右留白范围内。
 */
export function computeTooltipPosition(
  target: Pick<DOMRect, "top" | "bottom" | "left" | "width">,
  tip: Pick<DOMRect, "width" | "height">,
  viewport: { width: number; height: number },
): TooltipPosition {
  let top = target.top - tip.height - TOOLTIP_GAP
  if (top < VIEWPORT_PADDING) {
    const below = target.bottom + TOOLTIP_GAP
    top = below + tip.height <= viewport.height - VIEWPORT_PADDING ? below : VIEWPORT_PADDING
  }
  const centeredLeft = target.left + (target.width - tip.width) / 2
  const maxLeft = Math.max(VIEWPORT_PADDING, viewport.width - tip.width - VIEWPORT_PADDING)
  const left = Math.min(Math.max(centeredLeft, VIEWPORT_PADDING), maxLeft)
  return { top, left }
}

/**
 * 为容器提供自动溢出悬浮提示能力：通过单个事件委托监听容器内的悬停事件，
 * 仅在命中被截断的文本或超宽输入框时渲染一个轻量浮层，移出、点击或滚动后立即关闭。
 */
export function useOverflowTooltip(options: UseOverflowTooltipOptions = {}): UseOverflowTooltipResult {
  const { enabled = true, openDelay = DEFAULT_OPEN_DELAY } = options
  const coarsePointer = useCoarsePointer()
  const activeEnabled = enabled && !coarsePointer
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<number | undefined>(undefined)
  const pendingRef = useRef<OverflowCandidate | null>(null)
  const [active, setActive] = useState<OverflowCandidate | null>(null)
  const [position, setPosition] = useState<TooltipPosition | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const close = useCallback(() => {
    clearTimer()
    pendingRef.current = null
    setActive(null)
    setPosition(null)
  }, [clearTimer])

  useEffect(() => {
    if (!activeEnabled) close()
  }, [activeEnabled, close])

  useEffect(() => () => clearTimer(), [clearTimer])

  // 浮层展示期间监听滚动与窗口缩放，发生位移时立即收起，避免浮层脱离目标。
  useEffect(() => {
    if (!active) return
    const dismiss = () => close()
    window.addEventListener("scroll", dismiss, true)
    window.addEventListener("resize", dismiss)
    return () => {
      window.removeEventListener("scroll", dismiss, true)
      window.removeEventListener("resize", dismiss)
    }
  }, [active, close])

  // 浮层挂载后读取真实宽高并定位，防止右侧面板贴边或顶部空间不足时溢出视口。
  useLayoutEffect(() => {
    if (!active || !tipRef.current) return
    const targetRect = active.element.getBoundingClientRect()
    const tipRect = tipRef.current.getBoundingClientRect()
    setPosition(
      computeTooltipPosition(targetRect, tipRect, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    )
  }, [active])

  const onMouseOver = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (!activeEnabled || !containerRef.current) return
      const hit = findOverflowCandidate(e.target, containerRef.current)
      if (!hit) {
        if (pendingRef.current || active) close()
        return
      }
      const current = pendingRef.current ?? active
      if (current && current.element === hit.element && current.text === hit.text) return
      clearTimer()
      pendingRef.current = hit
      setActive(null)
      setPosition(null)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = undefined
        if (pendingRef.current?.element === hit.element && hit.element.isConnected) {
          setActive(hit)
        }
      }, openDelay)
    },
    [activeEnabled, active, clearTimer, close, openDelay],
  )

  const onMouseOut = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const current = pendingRef.current ?? active
      if (!current) return
      const related = e.relatedTarget
      if (related instanceof Node && current.element.contains(related)) return
      close()
    },
    [active, close],
  )

  const onFocus = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (e.target instanceof HTMLInputElement && !e.target.readOnly) {
        close()
      }
    },
    [close],
  )

  const portal =
    active && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            className="tn-overflow-tooltip"
            style={position ? { top: position.top, left: position.left } : { top: 0, left: 0, visibility: "hidden" }}
          >
            {active.text}
          </div>,
          document.body,
        )
      : null

  return {
    ref: containerRef,
    handlers: {
      onMouseOver,
      onMouseOut,
      onPointerDown: close,
      onFocus,
    },
    portal,
  }
}

/** OverflowTooltip 的选项。 */
export interface OverflowTooltipProps extends UseOverflowTooltipOptions {
  className?: string
  style?: CSSProperties
  children: ReactNode
}

/** 溢出悬浮提示容器：包住任意区域，自动为内部截断文本与超宽单行输入框提供悬停全文提示。 */
export function OverflowTooltip({
  enabled = true,
  openDelay,
  className,
  style,
  children,
}: OverflowTooltipProps): ReactNode {
  const { ref, handlers, portal } = useOverflowTooltip({ enabled, openDelay })
  return (
    <Box ref={ref} className={className} style={style} {...handlers}>
      {children}
      {portal}
    </Box>
  )
}

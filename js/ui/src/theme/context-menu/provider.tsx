// 上下文菜单全局单实例宿主与渲染器：
//   - 整个窗口仅挂载一个浮层与事件监听器，通过 DOM 冒泡路径实时采集上下文；
//   - mode="registered"（默认）：仅在命中已注册节点时接管右键；
//   - mode="global"：接管全部右键菜单，叠加内置编辑/选区/链接/图片原语与空白处兜底，按住 Shift+右键或标记 data-native-context-menu 可呼出浏览器原生菜单；
//   - 子树可通过 useContextMenuScope 在当前路由或面板期间叠加 mode、fallback、onInspectImage 等配置。

import { Button, Group, Menu, Modal, ScrollArea, Stack, Text, Tooltip } from "@mantine/core"
import { useOs } from "@mantine/hooks"
import { IconCopy, IconCursorText, IconSearch } from "@tabler/icons-react"
import {
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useText } from "../../i18n/i18n"
import { useBackDismiss } from "../back-dismiss"
import {
  CONTEXT_MENU_PRIORITY,
  type ContextMenuContribution,
  type ContextMenuResolution,
  type ContextMenuResolver,
  type ContextMenuSnapshot,
  filterContextMenuEntries,
  formatShortcut,
  type NormalizedContextMenuEntry,
  type NormalizedContextMenuSection,
  normalizeContextMenu,
  resolveContextMenuContribution,
} from "./model"
import {
  buildPrimitiveSections,
  captureContextMenuSnapshot,
  copyToClipboard,
  type PrimitiveSectionOptions,
} from "./primitives"
import {
  buildAncestorPath,
  collectContextMenuFromPath,
  findLongPressContextMenuTarget,
  hasLongPressContextMenu,
} from "./registry"
import { ContextMenuSheet } from "./sheet"

/** 上下文菜单接管模式：registered 仅接管已注册元素；global 接管整个文档并关闭浏览器默认右键菜单。 */
export type ContextMenuMode = "registered" | "global"

/** ContextMenuProvider 与局部作用域共享的配置项。 */
export interface ContextMenuOptions extends PrimitiveSectionOptions {
  /** 接管模式：默认 registered。 */
  mode?: ContextMenuMode
  /** 是否在 global 模式下叠加内置语义原语（编辑、文本选区、链接、图片），默认 true。 */
  primitives?: boolean
  /** 未命中任何业务节点与原语时（例如空白背景）的兜底菜单；省略时静默不弹出。 */
  fallback?: ContextMenuResolver
  /** 禁用上下文菜单宿主（全部交还浏览器原生菜单）。 */
  disabled?: boolean
}

/** ContextMenuProvider 的属性。 */
export interface ContextMenuProviderProps extends ContextMenuOptions {
  children: ReactNode
}

/** 供表格行等命令式调用方使用的上下文菜单控制器。 */
export interface ContextMenuController {
  /** 在指针事件位置打开上下文菜单，自动叠加路径上的原语与归一化管线。 */
  openAtEvent: (
    event: MouseEvent | React.MouseEvent,
    resolution: ContextMenuResolution,
    options?: { highlightTarget?: HTMLElement | null; primitives?: boolean },
  ) => void
  /** 沿已通过 useContextMenu 注册的目标元素及其祖先路径采集并打开上下文菜单。 */
  openForElement: (
    element: HTMLElement,
    event?: MouseEvent | React.MouseEvent,
    options?: { highlightTarget?: HTMLElement | null; primitives?: boolean },
  ) => boolean
  /** 关闭当前打开的上下文菜单。 */
  close: () => void
}

interface ScopeEntry {
  id: number
  options: ContextMenuOptions
}

interface InternalContextValue {
  controller: ContextMenuController
  upsertScope: (id: number, options: ContextMenuOptions) => void
  removeScope: (id: number) => void
}

const ContextMenuInternalContext = createContext<InternalContextValue | null>(null)

interface OpenState {
  seq: number
  x: number
  y: number
  presentation: "menu" | "sheet"
  sections: NormalizedContextMenuSection[]
  highlightTarget: HTMLElement | null
}

/** 获取当前上下文菜单控制器（供 DataTable 等命令式入口使用）；未处于 Provider 中时返回 null。 */
export function useContextMenuController(): ContextMenuController | null {
  return useContext(ContextMenuInternalContext)?.controller ?? null
}

/** 在当前路由或子树生命周期内动态覆写上下文菜单配置（如工作区级 fallback 或灯箱回调）。 */
export function useContextMenuScope(options: ContextMenuOptions | null | undefined): void {
  const ctx = useContext(ContextMenuInternalContext)
  const idRef = useRef<number | null>(null)
  if (idRef.current === null) {
    idRef.current = nextScopeId++
  }
  const id = idRef.current
  useEffect(() => {
    if (!ctx || !options) return
    ctx.upsertScope(id, options)
    return () => ctx.removeScope(id)
  }, [ctx, id, options])
}

let nextScopeId = 1

/** 触屏长按进入按压视觉反馈的延迟（毫秒），避免普通点击或滑动误闪。 */
const LONG_PRESS_FEEDBACK_DELAY_MS = 120
/** 触屏长按触发底部动作表的延迟（毫秒）。 */
const LONG_PRESS_TRIGGER_DELAY_MS = 420
/** 触屏长按蓄力阶段挂在目标节点上的按压反馈属性名。 */
const LONG_PRESS_PRESSING_ATTR = "data-tn-context-menu-pressing"

/** 判断当前设备是否主要为粗指针触屏，移动端保留系统原生选词与长按体验。 */
function isCoarseTouchPointer(event: MouseEvent): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  const pointerType = (event as PointerEvent).pointerType
  if (pointerType === "touch") return true
  if (pointerType === "mouse" || pointerType === "pen") return false
  return window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(pointer: fine)").matches
}

/** 判断目标节点或其祖先是否显式放行原生右键菜单。 */
function isNativeEscapeTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined") return false
  const el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  return Boolean(el?.closest("[data-native-context-menu]"))
}

/** 判断当前环境是否应以底部动作表形式展示上下文菜单。 */
function shouldUseSheetPresentation(event?: MouseEvent | React.MouseEvent): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  const nativeEvent = event ? ("nativeEvent" in event ? event.nativeEvent : event) : undefined
  if (nativeEvent && (nativeEvent as PointerEvent).pointerType === "touch") return true
  return window.matchMedia("(max-width: 47.99em), (pointer: coarse)").matches
}

/** 判断目标节点是否位于不应触发长按菜单的原生编辑或交互控件内。 */
function isLongPressIgnoredTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined") return true
  const el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  if (!el) return true
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable="true"], [data-native-context-menu], [data-tn-context-menu-dropdown], .tn-sheet',
    ),
  )
}
/** 判断目标节点是否位于当前已打开的上下文菜单浮层内部。 */
function isInsideMenuDropdown(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined") return false
  const el = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null
  return Boolean(el?.closest("[data-tn-context-menu-dropdown]"))
}

/** 计算命令式触发时的安全定位坐标，键盘触发导致坐标为 (0, 0) 时自动回退到触发元素边界框。 */
function resolveAnchorPoint(
  event: MouseEvent | React.MouseEvent | undefined,
  fallbackElement: HTMLElement | null,
): { x: number; y: number; source: "pointer" | "keyboard" } {
  const nativeEvent = event ? ("nativeEvent" in event ? event.nativeEvent : event) : undefined
  if (nativeEvent && (nativeEvent.clientX !== 0 || nativeEvent.clientY !== 0)) {
    return { x: nativeEvent.clientX, y: nativeEvent.clientY, source: "pointer" }
  }
  if (fallbackElement && typeof window !== "undefined") {
    const rect = fallbackElement.getBoundingClientRect()
    return {
      x: Math.max(8, Math.min(window.innerWidth - 8, rect.left + Math.min(rect.width / 2, 24))),
      y: Math.max(8, Math.min(window.innerHeight - 8, rect.bottom)),
      source: "keyboard",
    }
  }
  return { x: 8, y: 8, source: "keyboard" }
}

/** 将根配置与活跃作用域栈按从外到内合并为生效配置。 */
function resolveEffectiveOptions(
  base: ContextMenuOptions,
  scopes: readonly ScopeEntry[],
): Required<Pick<ContextMenuOptions, "mode" | "primitives" | "disabled">> &
  Omit<ContextMenuOptions, "mode" | "primitives" | "disabled"> {
  let merged: ContextMenuOptions = { ...base }
  for (const s of scopes) {
    merged = {
      ...merged,
      ...Object.fromEntries(Object.entries(s.options).filter(([, v]) => v !== undefined)),
    }
  }
  return {
    ...merged,
    mode: merged.mode ?? "registered",
    primitives: merged.primitives ?? true,
    disabled: merged.disabled ?? false,
  }
}

/** 全局单实例上下文菜单宿主；若嵌套在已有 Provider 内部，自动退化为配置覆写作用域。 */
export function ContextMenuProvider({ children, ...baseProps }: ContextMenuProviderProps): ReactNode {
  const parent = useContext(ContextMenuInternalContext)
  if (parent) {
    return <NestedContextMenuScope options={baseProps}>{children}</NestedContextMenuScope>
  }
  return <RootContextMenuProvider {...baseProps}>{children}</RootContextMenuProvider>
}

function NestedContextMenuScope({
  options,
  children,
}: {
  options: ContextMenuOptions
  children: ReactNode
}): ReactNode {
  useContextMenuScope(options)
  return children
}

function RootContextMenuProvider({
  children,
  mode,
  primitives,
  fallback,
  disabled,
  onInspectImage,
  onPasteDenied,
  onCopied,
}: ContextMenuProviderProps): ReactNode {
  const t = useText()
  const [openState, setOpenState] = useState<OpenState | null>(null)
  const [selectTextValue, setSelectTextValue] = useState<string | null>(null)
  const seqRef = useRef(0)
  const scopesRef = useRef<ScopeEntry[]>([])
  const baseOptionsRef = useRef<ContextMenuOptions>({})
  baseOptionsRef.current = { mode, primitives, fallback, disabled, onInspectImage, onPasteDenied, onCopied }
  const tRef = useRef(t)
  tRef.current = t

  const upsertScope = useCallback((id: number, options: ContextMenuOptions) => {
    const idx = scopesRef.current.findIndex((s) => s.id === id)
    if (idx >= 0) {
      scopesRef.current[idx] = { id, options }
    } else {
      scopesRef.current.push({ id, options })
    }
  }, [])

  const removeScope = useCallback((id: number) => {
    scopesRef.current = scopesRef.current.filter((s) => s.id !== id)
  }, [])

  const close = useCallback(() => {
    setOpenState(null)
  }, [])

  // 移动端“选择文本”弹窗打开期间按返回键仅关闭弹窗，不离开当前页面。
  useBackDismiss(selectTextValue !== null, () => setSelectTextValue(null))

  // 维护当前被右键的语义主体高亮属性，菜单关闭或切换目标时立刻清除。
  useEffect(() => {
    const target = openState?.highlightTarget
    if (!target) return
    target.setAttribute("data-context-menu-open", "true")
    return () => {
      target.removeAttribute("data-context-menu-open")
    }
  }, [openState?.highlightTarget])

  // 根据快照与业务贡献列表完成原语叠加、兜底解析和归一化并打开浮层。
  const openResolved = useCallback(
    (
      snapshot: ContextMenuSnapshot,
      businessContributions: readonly ContextMenuContribution[],
      highlightTarget: HTMLElement | null,
      includePrimitives: boolean,
      presentation: "menu" | "sheet",
    ): boolean => {
      const opts = resolveEffectiveOptions(baseOptionsRef.current, scopesRef.current)
      // 先按 mode="replace" 截断外层业务贡献，再正交叠加内置原语（由 includePrimitives 独立控制）。
      const activeBusiness: ContextMenuContribution[] = []
      for (const item of businessContributions) {
        activeBusiness.push(item)
        if (item.mode === "replace") break
      }
      const all: ContextMenuContribution[] = activeBusiness.map((item) => ({ ...item, mode: "merge" }))

      if (presentation === "sheet") {
        const selectableText = activeBusiness
          .find((item) => Boolean(item.selectableText?.trim()))
          ?.selectableText?.trim()
        if (selectableText) {
          all.push({
            sections: [
              {
                id: "tenon.select_text",
                priority: CONTEXT_MENU_PRIORITY.secondary,
                entries: [
                  {
                    type: "item",
                    id: "tenon.select_text",
                    label: tRef.current("tenon.context_menu.select_text"),
                    icon: <IconCursorText size={15} stroke={1.6} />,
                    onSelect: () => setSelectTextValue(selectableText),
                  },
                ],
              },
            ],
          })
        }
      }

      const shouldAddPrimitives =
        includePrimitives && opts.primitives && (opts.mode === "global" || activeBusiness.length > 0)
      if (shouldAddPrimitives) {
        const primSections = buildPrimitiveSections(snapshot, tRef.current, {
          onInspectImage: opts.onInspectImage,
          onPasteDenied: opts.onPasteDenied,
          onCopied: opts.onCopied,
        })
        if (primSections.length > 0) {
          all.push({ sections: primSections })
        }
      }

      let sections = normalizeContextMenu(all)
      if (sections.length === 0 && opts.mode === "global" && opts.fallback) {
        const fb = resolveContextMenuContribution(opts.fallback(snapshot), null)
        if (fb) sections = normalizeContextMenu([fb])
      }

      if (sections.length === 0) {
        setOpenState(null)
        return false
      }

      seqRef.current += 1
      setOpenState({
        seq: seqRef.current,
        x: snapshot.x,
        y: snapshot.y,
        presentation,
        sections,
        highlightTarget,
      })
      return true
    },
    [],
  )

  const openAtEvent = useCallback<ContextMenuController["openAtEvent"]>(
    (event, resolution, options) => {
      const nativeEvent = "nativeEvent" in event ? event.nativeEvent : event
      if (nativeEvent.shiftKey || isNativeEscapeTarget(nativeEvent.target)) return
      const triggerEl =
        "currentTarget" in event && event.currentTarget instanceof HTMLElement
          ? event.currentTarget
          : nativeEvent.target instanceof HTMLElement
            ? nativeEvent.target
            : null
      const { x, y, source } = resolveAnchorPoint(event, triggerEl)
      const snapshot = captureContextMenuSnapshot(nativeEvent.target, x, y, source)
      const defaultHighlight =
        options?.highlightTarget !== undefined
          ? options.highlightTarget
          : (snapshot.targetElement?.closest<HTMLElement>("tr") ?? snapshot.targetElement)
      const contribution = resolveContextMenuContribution(resolution, defaultHighlight)
      if (!contribution) return
      nativeEvent.preventDefault()
      nativeEvent.stopPropagation()
      const includePrimitives = options?.primitives ?? contribution.primitives ?? true
      const presentation = shouldUseSheetPresentation(event) ? "sheet" : "menu"
      openResolved(snapshot, [contribution], contribution.highlightTarget ?? null, includePrimitives, presentation)
    },
    [openResolved],
  )

  const openForElement = useCallback<ContextMenuController["openForElement"]>(
    (element, event, options) => {
      const nativeEvent = event ? ("nativeEvent" in event ? event.nativeEvent : event) : undefined
      if (nativeEvent && (nativeEvent.shiftKey || isNativeEscapeTarget(nativeEvent.target))) return false
      const triggerEl =
        event && "currentTarget" in event && event.currentTarget instanceof HTMLElement
          ? event.currentTarget
          : nativeEvent?.target instanceof HTMLElement
            ? nativeEvent.target
            : null
      const { x, y, source } = resolveAnchorPoint(event, triggerEl ?? element)
      const snapshot = captureContextMenuSnapshot(element, x, y, source)
      const collected = collectContextMenuFromPath(buildAncestorPath(element), snapshot)
      if (collected.contributions.length === 0) return false
      if (nativeEvent) {
        nativeEvent.preventDefault()
        nativeEvent.stopPropagation()
      }
      const highlightTarget =
        options?.highlightTarget !== undefined ? options.highlightTarget : collected.highlightTarget
      const includePrimitives = options?.primitives ?? collected.includePrimitives
      const presentation = shouldUseSheetPresentation(event) ? "sheet" : "menu"
      return openResolved(snapshot, collected.contributions, highlightTarget, includePrimitives, presentation)
    },
    [openResolved],
  )

  // 全局右键捕获、键盘菜单键（ContextMenu / Shift+F10）与已注册节点的触屏长按支持。
  useEffect(() => {
    if (typeof document === "undefined") return

    let longPressTimer: number | undefined
    let pressingTimer: number | undefined
    let pressingTarget: HTMLElement | null = null
    let longPressTriggered = false
    let startX = 0
    let startY = 0
    let suppressClickUntil = 0

    const clearPressingFeedback = () => {
      if (pressingTimer !== undefined) {
        window.clearTimeout(pressingTimer)
        pressingTimer = undefined
      }
      if (pressingTarget) {
        pressingTarget.removeAttribute(LONG_PRESS_PRESSING_ATTR)
        pressingTarget = null
      }
    }

    const cancelLongPress = () => {
      clearPressingFeedback()
      if (longPressTimer !== undefined) {
        window.clearTimeout(longPressTimer)
        longPressTimer = undefined
      }
    }

    const onContextMenu = (event: MouseEvent) => {
      const opts = resolveEffectiveOptions(baseOptionsRef.current, scopesRef.current)
      if (opts.disabled) return
      if (event.defaultPrevented) return
      // 在已打开的自定义菜单内部右键直接吞掉，不露出浏览器菜单。
      if (isInsideMenuDropdown(event.target)) {
        event.preventDefault()
        return
      }
      // Shift+右键或显式标记 data-native-context-menu 始终放行浏览器原生菜单。
      if (event.shiftKey || isNativeEscapeTarget(event.target)) return

      const snapshot = captureContextMenuSnapshot(event.target, event.clientX, event.clientY, "pointer")
      const path =
        typeof event.composedPath === "function" ? event.composedPath() : buildAncestorPath(snapshot.targetElement)

      if (isCoarseTouchPointer(event)) {
        // 触屏端仅对启用了长按手势的业务元素拦截系统长按菜单，保留文本选区与原生选词。
        if (!isLongPressIgnoredTarget(event.target) && hasLongPressContextMenu(path)) {
          event.preventDefault()
        }
        return
      }

      const collected = collectContextMenuFromPath(path, snapshot)

      // registered 模式下若路径上没有任何已注册节点，放行浏览器原生菜单。
      if (opts.mode === "registered" && collected.contributions.length === 0) {
        setOpenState(null)
        return
      }

      event.preventDefault()
      openResolved(snapshot, collected.contributions, collected.highlightTarget, collected.includePrimitives, "menu")
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return
      if (!event.isPrimary || event.button !== 0) {
        cancelLongPress()
        return
      }
      cancelLongPress()
      longPressTriggered = false
      const opts = resolveEffectiveOptions(baseOptionsRef.current, scopesRef.current)
      if (opts.disabled || isLongPressIgnoredTarget(event.target)) return
      const targetEl =
        event.target instanceof HTMLElement
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null
      const path = typeof event.composedPath === "function" ? event.composedPath() : buildAncestorPath(targetEl)
      const longPressTarget = findLongPressContextMenuTarget(path)
      if (!longPressTarget) return

      startX = event.clientX
      startY = event.clientY
      const target = event.target
      pressingTimer = window.setTimeout(() => {
        pressingTimer = undefined
        pressingTarget = longPressTarget
        longPressTarget.setAttribute(LONG_PRESS_PRESSING_ATTR, "true")
      }, LONG_PRESS_FEEDBACK_DELAY_MS)
      longPressTimer = window.setTimeout(() => {
        longPressTimer = undefined
        clearPressingFeedback()
        const snapshot = captureContextMenuSnapshot(target, startX, startY, "pointer")
        const collected = collectContextMenuFromPath(path, snapshot)
        if (collected.contributions.length === 0) return
        if (
          openResolved(
            snapshot,
            collected.contributions,
            collected.highlightTarget,
            collected.includePrimitives,
            "sheet",
          )
        ) {
          longPressTriggered = true
          suppressClickUntil = Date.now() + 800
          window.getSelection?.()?.removeAllRanges()
          navigator.vibrate?.(10)
        }
      }, LONG_PRESS_TRIGGER_DELAY_MS)
    }

    const onPointerMove = (event: PointerEvent) => {
      if (longPressTimer === undefined || event.pointerType !== "touch") return
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10) {
        cancelLongPress()
      }
    }

    const onPointerEnd = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return
      cancelLongPress()
      if (longPressTriggered) {
        longPressTriggered = false
        suppressClickUntil = Date.now() + 400
      }
    }

    const onClickCapture = (event: MouseEvent) => {
      if (Date.now() < suppressClickUntil) {
        suppressClickUntil = 0
        event.preventDefault()
        event.stopPropagation()
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const opts = resolveEffectiveOptions(baseOptionsRef.current, scopesRef.current)
      if (opts.disabled) return
      const isMenuKey = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")
      if (!isMenuKey) return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
      if (isNativeEscapeTarget(active)) return
      const rect = active.getBoundingClientRect()
      const x = Math.max(8, Math.min(window.innerWidth - 8, rect.left + Math.min(rect.width / 2, 24)))
      const y = Math.max(8, Math.min(window.innerHeight - 8, rect.bottom))
      const snapshot = captureContextMenuSnapshot(active, x, y, "keyboard")
      const collected = collectContextMenuFromPath(buildAncestorPath(active), snapshot)
      if (opts.mode === "registered" && collected.contributions.length === 0) return
      event.preventDefault()
      openResolved(snapshot, collected.contributions, collected.highlightTarget, collected.includePrimitives, "menu")
    }

    document.addEventListener("contextmenu", onContextMenu)
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("pointermove", onPointerMove, true)
    document.addEventListener("pointerup", onPointerEnd, true)
    document.addEventListener("pointercancel", onPointerEnd, true)
    document.addEventListener("scroll", cancelLongPress, true)
    document.addEventListener("click", onClickCapture, true)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      cancelLongPress()
      document.removeEventListener("contextmenu", onContextMenu)
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("pointermove", onPointerMove, true)
      document.removeEventListener("pointerup", onPointerEnd, true)
      document.removeEventListener("pointercancel", onPointerEnd, true)
      document.removeEventListener("scroll", cancelLongPress, true)
      document.removeEventListener("click", onClickCapture, true)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [openResolved])

  // 桌面浮动菜单打开态下的自动收起：外部滚动、窗口失焦、尺寸变化或历史导航时关闭菜单。
  useEffect(() => {
    if (openState?.presentation !== "menu" || typeof window === "undefined") return
    const onScroll = (event: Event) => {
      if (isInsideMenuDropdown(event.target)) return
      setOpenState(null)
    }
    const onDismiss = () => setOpenState(null)
    window.addEventListener("scroll", onScroll, true)
    window.addEventListener("blur", onDismiss)
    window.addEventListener("resize", onDismiss)
    window.addEventListener("popstate", onDismiss)
    return () => {
      window.removeEventListener("scroll", onScroll, true)
      window.removeEventListener("blur", onDismiss)
      window.removeEventListener("resize", onDismiss)
      window.removeEventListener("popstate", onDismiss)
    }
  }, [openState])

  const controller = useMemo<ContextMenuController>(
    () => ({ openAtEvent, openForElement, close }),
    [openAtEvent, openForElement, close],
  )
  const contextValue = useMemo<InternalContextValue>(
    () => ({ controller, upsertScope, removeScope }),
    [controller, upsertScope, removeScope],
  )

  return (
    <ContextMenuInternalContext.Provider value={contextValue}>
      {children}
      {openState && openState.presentation === "sheet" && (
        <ContextMenuSheet opened sections={openState.sections} onClose={close} />
      )}
      <Modal
        opened={selectTextValue !== null}
        onClose={() => setSelectTextValue(null)}
        title={t("tenon.context_menu.select_text")}
        centered
        size="md"
        zIndex={420}
      >
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            {t("tenon.context_menu.select_text_hint")}
          </Text>
          <ScrollArea.Autosize mah="52dvh" type="auto">
            <Text className="tn-selectable tn-context-menu-select-text" data-native-context-menu="true">
              {selectTextValue ?? ""}
            </Text>
          </ScrollArea.Autosize>
          <Group justify="flex-end" gap="xs" mt="xs">
            <Button variant="default" size="sm" onClick={() => setSelectTextValue(null)}>
              {t("tenon.common.close")}
            </Button>
            <Button
              size="sm"
              leftSection={<IconCopy size={15} stroke={1.6} />}
              onClick={() => {
                if (!selectTextValue) return
                const opts = resolveEffectiveOptions(baseOptionsRef.current, scopesRef.current)
                void copyToClipboard(selectTextValue).then((ok) => {
                  if (ok) {
                    opts.onCopied?.(selectTextValue)
                    setSelectTextValue(null)
                  }
                })
              }}
            >
              {t("tenon.context_menu.copy_all")}
            </Button>
          </Group>
        </Stack>
      </Modal>
      {openState && openState.presentation === "menu" && (
        <Menu
          key={openState.seq}
          opened
          onChange={(opened) => {
            if (!opened) setOpenState(null)
          }}
          withinPortal
          position="bottom-start"
          offset={2}
          shadow="md"
          trapFocus={false}
          returnFocus={false}
          loop
          middlewares={{ flip: true, shift: { padding: 8 } }}
          transitionProps={{ duration: 90 }}
          zIndex={400}
        >
          <Menu.Target>
            <div
              aria-hidden
              style={{
                position: "fixed",
                left: openState.x,
                top: openState.y,
                width: 0,
                height: 0,
                pointerEvents: "none",
              }}
            />
          </Menu.Target>
          <ContextMenuDropdownContent sections={openState.sections} close={close} />
        </Menu>
      )}
    </ContextMenuInternalContext.Provider>
  )
}

/** 渲染规范化菜单分组为桌面端 Menu.Dropdown，供上下文菜单宿主与 ActionMenu 共用。 */
export function ContextMenuDropdownContent({
  sections,
  close,
}: {
  sections: readonly NormalizedContextMenuSection[]
  close: () => void
}): ReactNode {
  const t = useText()
  const os = useOs()
  const isMac = os === "macos" || os === "ios"
  return (
    <Menu.Dropdown className="tn-context-menu-dropdown" data-tn-context-menu-dropdown="true">
      {sections.map((section, idx) => (
        <Fragment key={section.id}>
          {idx > 0 && <Menu.Divider />}
          {section.label && <Menu.Label>{section.label}</Menu.Label>}
          {renderEntries(section.entries, isMac, close, t)}
        </Fragment>
      ))}
    </Menu.Dropdown>
  )
}

/** 渲染快捷键右侧提示。 */
function renderShortcut(shortcut: string | undefined, isMac: boolean): ReactNode {
  if (!shortcut) return undefined
  const formatted = formatShortcut(shortcut, isMac)
  if (!formatted) return undefined
  return <span className="tn-context-menu-shortcut">{formatted}</span>
}

/** 递归渲染规范化后的上下文菜单项集合。 */
function renderEntries(
  entries: readonly NormalizedContextMenuEntry[],
  isMac: boolean,
  close: () => void,
  t: ReturnType<typeof useText>,
): ReactNode {
  return entries.map((entry) => {
    switch (entry.type) {
      case "item":
        return (
          <Menu.Item
            key={entry.id}
            leftSection={entry.icon}
            rightSection={renderShortcut(entry.shortcut, isMac)}
            color={entry.danger ? "red" : undefined}
            disabled={entry.disabled}
            closeMenuOnClick={entry.closeOnClick ?? true}
            onClick={() => {
              entry.onSelect()
              if (entry.closeOnClick ?? true) close()
            }}
          >
            {entry.label}
          </Menu.Item>
        )

      case "checkbox":
        return <CheckboxItemRenderer key={entry.id} entry={entry} isMac={isMac} close={close} />

      case "radio-group":
        return <RadioGroupRenderer key={entry.id} entry={entry} isMac={isMac} close={close} />

      case "action-row":
        return <ActionRowRenderer key={entry.id} entry={entry} close={close} />

      case "submenu":
        return <SubmenuRenderer key={entry.id} entry={entry} isMac={isMac} close={close} t={t} />
      default:
        return null
    }
  })
}

/** 横向快捷动作条渲染器：用于表情回应、色块等紧凑图标行。 */
function ActionRowRenderer({
  entry,
  close,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "action-row" }>
  close: () => void
}): ReactNode {
  return (
    <fieldset className="tn-context-menu-action-row" aria-label={entry.label}>
      {entry.items.map((item) => {
        const button = (
          <button
            key={item.id}
            type="button"
            className="tn-context-menu-action-btn"
            data-active={item.active || undefined}
            disabled={item.disabled}
            aria-label={item.label}
            aria-pressed={item.active !== undefined ? item.active : undefined}
            onClick={() => {
              if (item.disabled) return
              item.onSelect()
              if (item.closeOnClick ?? true) close()
            }}
          >
            {item.icon}
          </button>
        )
        if (typeof item.icon === "string" && item.label === item.icon) {
          return button
        }
        return (
          <Tooltip key={item.id} label={item.label} openDelay={350} zIndex={450}>
            {button}
          </Tooltip>
        )
      })}
    </fieldset>
  )
}

/** 渲染单选/复选菜单项的主体内容：带图标时并排展示图标与文字，保留 Mantine 左侧勾选指示器。 */
function renderOptionContent(label: string, icon?: ReactNode): ReactNode {
  if (!icon) return label
  return (
    <span className="tn-context-menu-option-content">
      <span className="tn-context-menu-option-icon">{icon}</span>
      <span className="tn-context-menu-option-label">{label}</span>
    </span>
  )
}

/** 勾选菜单项渲染器：在连续勾选（closeOnClick=false）期间即时反馈勾选态，并随外部 checked 同步。 */
function CheckboxItemRenderer({
  entry,
  isMac,
  close,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "checkbox" }>
  isMac: boolean
  close: () => void
}): ReactNode {
  const [checked, setChecked] = useState(entry.checked)
  useEffect(() => {
    setChecked(entry.checked)
  }, [entry.checked])
  return (
    <Menu.CheckboxItem
      checked={checked}
      disabled={entry.disabled}
      closeMenuOnClick={entry.closeOnClick ?? false}
      rightSection={renderShortcut(entry.shortcut, isMac)}
      onChange={(next) => {
        setChecked(next)
        entry.onChange(next)
        if (entry.closeOnClick) close()
      }}
    >
      {renderOptionContent(entry.label, entry.icon)}
    </Menu.CheckboxItem>
  )
}

/** 单选分组渲染器：支持连续切换而不关闭菜单时的即时选中反馈，并渲染选项图标与同步外部 value。 */
function RadioGroupRenderer({
  entry,
  isMac,
  close,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "radio-group" }>
  isMac: boolean
  close: () => void
}): ReactNode {
  const [value, setValue] = useState(entry.value)
  useEffect(() => {
    setValue(entry.value)
  }, [entry.value])
  return (
    <>
      {entry.label && <Menu.Label>{entry.label}</Menu.Label>}
      <Menu.RadioGroup
        value={value}
        onChange={(next) => {
          setValue(next)
          entry.onChange(next)
          if (entry.closeOnClick ?? true) close()
        }}
      >
        {entry.options.map((opt) => (
          <Menu.RadioItem
            key={opt.value}
            value={opt.value}
            disabled={opt.disabled}
            closeMenuOnClick={entry.closeOnClick ?? true}
            rightSection={renderShortcut(opt.shortcut, isMac)}
          >
            {renderOptionContent(opt.label, opt.icon)}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </>
  )
}

/** 级联子菜单渲染器：支持可选实时搜索过滤与长列表内部滚动。 */
function SubmenuRenderer({
  entry,
  isMac,
  close,
  t,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "submenu" }>
  isMac: boolean
  close: () => void
  t: ReturnType<typeof useText>
}): ReactNode {
  const [query, setQuery] = useState("")
  const needle = query.trim()
  const filtered = useMemo(
    () => (entry.searchable && needle ? filterContextMenuEntries(entry.entries, needle) : entry.entries),
    [entry.entries, entry.searchable, needle],
  )

  return (
    <Menu.Sub position="right-start" offset={4} openDelay={80} closeDelay={160} safeAreaPolygon>
      <Menu.Sub.Target>
        <Menu.Sub.Item leftSection={entry.icon} disabled={entry.disabled}>
          {entry.label}
        </Menu.Sub.Item>
      </Menu.Sub.Target>
      <Menu.Sub.Dropdown className="tn-context-menu-dropdown" data-tn-context-menu-dropdown="true">
        {entry.searchable && (
          <Menu.Search
            className="tn-context-menu-search"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder={entry.searchPlaceholder ?? t("tenon.context_menu.search")}
            leftSection={<IconSearch size={13} stroke={1.6} />}
            size="xs"
          />
        )}
        <ScrollArea.Autosize mah={320} type="auto" offsetScrollbars={false}>
          {filtered.length > 0 ? (
            renderEntries(filtered, isMac, close, t)
          ) : (
            <Text size="xs" c="dimmed" px="sm" py="xs">
              {entry.emptyLabel ?? t("tenon.context_menu.empty")}
            </Text>
          )}
        </ScrollArea.Autosize>
      </Menu.Sub.Dropdown>
    </Menu.Sub>
  )
}

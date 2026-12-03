// 原生应用质感引擎：统一管理应用壳层标记、PWA 独立窗口状态、防幽灵拖拽、外部文件误拖跳转拦截与浏览器残留快捷键接管。

import { useEffect, useSyncExternalStore } from "react"

/** 展开到根路由 <html> 的属性，在服务端渲染首帧即激活应用原生壳层样式。 */
export const appHtmlProps = { "data-tn-app": "true" } as const

/** installAppFeel 与 UIProvider.appFeel 的配置选项。 */
export interface AppFeelOptions {
  /** 在 documentElement 标记 data-tn-app="true" 以启用应用层原生 CSS 规则；默认 true。 */
  surface?: boolean
  /** 拦截图片、链接与非文本选区元素的浏览器默认幽灵拖拽（保留 [draggable="true"] 与 [data-tn-draggable]）；默认 true。 */
  preventGhostDrag?: boolean
  /** 在未被上传区消费时拦截外部文件拖入引起的整页跳转；默认 true。 */
  preventFileDrop?: boolean
  /** 拦截未消费的浏览器残留快捷键（Mod+S 另存网页、Mod+P 打印整页）；默认 true。 */
  blockBrowserShortcuts?: boolean | { save?: boolean; print?: boolean }
}

const STANDALONE_QUERIES = ["(display-mode: standalone)", "(display-mode: window-controls-overlay)"]

/** 判断当前是否运行在桌面宿主或已安装的独立 PWA 窗口中。 */
export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false
  if ((window as { tenonHost?: unknown }).tenonHost) return true
  if (typeof window.matchMedia === "function" && STANDALONE_QUERIES.some((q) => window.matchMedia(q).matches)) {
    return true
  }
  if (typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true) {
    return true
  }
  return false
}

/** 订阅当前运行环境是否处于已安装 PWA 独立窗口或桌面宿主中。 */
export function useStandalone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {}
      const list = STANDALONE_QUERIES.map((q) => window.matchMedia(q))
      for (const mql of list) {
        mql.addEventListener("change", onChange)
      }
      return () => {
        for (const mql of list) {
          mql.removeEventListener("change", onChange)
        }
      }
    },
    isStandaloneDisplay,
    () => false,
  )
}

function resolveShortcutBlock(option: AppFeelOptions["blockBrowserShortcuts"]): { save: boolean; print: boolean } {
  if (option === false) return { save: false, print: false }
  if (option === true || option === undefined) return { save: true, print: true }
  return { save: option.save !== false, print: option.print !== false }
}

function hasTextSelectionInside(target: HTMLElement): boolean {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false
  return target.contains(sel.anchorNode) || target.contains(sel.focusNode)
}

function isFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes("Files")
}

/** 安装原生应用质感事件拦截与文档标记，返回清理函数。 */
export function installAppFeel(options: AppFeelOptions = {}): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {}
  }

  const root = document.documentElement
  const hadAppAttr = root.hasAttribute("data-tn-app")
  const hadStandaloneAttr = root.hasAttribute("data-tn-standalone")
  const enableSurface = options.surface !== false
  const preventGhostDrag = options.preventGhostDrag !== false
  const preventFileDrop = options.preventFileDrop !== false
  const shortcuts = resolveShortcutBlock(options.blockBrowserShortcuts)

  if (enableSurface) {
    root.dataset.tnApp = "true"
  }

  const syncStandalone = () => {
    if (isStandaloneDisplay()) {
      root.dataset.tnStandalone = "true"
    } else {
      delete root.dataset.tnStandalone
    }
  }
  syncStandalone()

  const standaloneMedia =
    typeof window.matchMedia === "function" ? STANDALONE_QUERIES.map((q) => window.matchMedia(q)) : []
  for (const mql of standaloneMedia) {
    mql.addEventListener("change", syncStandalone)
  }

  const onDragStart = (event: DragEvent) => {
    if (!preventGhostDrag || event.defaultPrevented) return
    const rawTarget = event.target
    const el = rawTarget instanceof HTMLElement ? rawTarget : rawTarget instanceof Node ? rawTarget.parentElement : null
    if (!el) return
    if (el.closest('[draggable="true"], [data-tn-draggable]')) return
    if (el.closest("input, textarea, [contenteditable]")) return
    if (el.closest("img, a")) {
      event.preventDefault()
      return
    }
    if (!hasTextSelectionInside(el)) {
      event.preventDefault()
    }
  }

  const onDragOver = (event: DragEvent) => {
    if (!preventFileDrop || event.defaultPrevented || !isFileDrag(event)) return
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "none"
    }
  }

  const onDrop = (event: DragEvent) => {
    if (!preventFileDrop || event.defaultPrevented || !isFileDrag(event)) return
    event.preventDefault()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    const key = event.key.toLowerCase()
    if ((key === "s" && shortcuts.save) || (key === "p" && shortcuts.print)) {
      event.preventDefault()
    }
  }

  if (preventGhostDrag) {
    document.addEventListener("dragstart", onDragStart)
  }
  if (preventFileDrop) {
    window.addEventListener("dragover", onDragOver)
    window.addEventListener("drop", onDrop)
  }
  if (shortcuts.save || shortcuts.print) {
    window.addEventListener("keydown", onKeyDown)
  }

  return () => {
    for (const mql of standaloneMedia) {
      mql.removeEventListener("change", syncStandalone)
    }
    if (preventGhostDrag) {
      document.removeEventListener("dragstart", onDragStart)
    }
    if (preventFileDrop) {
      window.removeEventListener("dragover", onDragOver)
      window.removeEventListener("drop", onDrop)
    }
    if (shortcuts.save || shortcuts.print) {
      window.removeEventListener("keydown", onKeyDown)
    }
    if (enableSurface && !hadAppAttr) {
      delete root.dataset.tnApp
    }
    if (!hadStandaloneAttr) {
      delete root.dataset.tnStandalone
    }
  }
}

/** AppFeelSync 在 UIProvider 根部挂载原生应用质感引擎，不渲染任何 DOM。 */
export function AppFeelSync({ options }: { options?: boolean | AppFeelOptions }): null {
  const disabled = options === false
  const surface = disabled ? false : typeof options === "object" ? options.surface : undefined
  const preventGhostDrag = disabled ? false : typeof options === "object" ? options.preventGhostDrag : undefined
  const preventFileDrop = disabled ? false : typeof options === "object" ? options.preventFileDrop : undefined
  const shortcuts = disabled ? false : typeof options === "object" ? options.blockBrowserShortcuts : undefined
  const shortcutSave = typeof shortcuts === "object" ? shortcuts.save : shortcuts
  const shortcutPrint = typeof shortcuts === "object" ? shortcuts.print : shortcuts

  useEffect(() => {
    if (disabled) {
      if (typeof document !== "undefined") {
        delete document.documentElement.dataset.tnApp
      }
      return
    }
    const blockBrowserShortcuts =
      typeof shortcutSave === "boolean" || typeof shortcutPrint === "boolean"
        ? { save: shortcutSave !== false, print: shortcutPrint !== false }
        : shortcutSave
    return installAppFeel({
      surface,
      preventGhostDrag,
      preventFileDrop,
      blockBrowserShortcuts,
    })
  }, [disabled, preventFileDrop, preventGhostDrag, shortcutPrint, shortcutSave, surface])

  return null
}

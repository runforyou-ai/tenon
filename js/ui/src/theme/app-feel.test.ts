import { afterEach, describe, expect, it, vi } from "vitest"
import { appHtmlProps, installAppFeel, isStandaloneDisplay } from "./app-feel"

class FakeClassList {
  private readonly set = new Set<string>()
  contains(token: string) {
    return this.set.has(token)
  }
}

class FakeElement {
  dataset: Record<string, string | undefined> = {}
  classList = new FakeClassList()
  private attrs = new Map<string, string>()

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value)
  }

  removeAttribute(name: string) {
    this.attrs.delete(name)
  }

  hasAttribute(name: string) {
    return (
      this.attrs.has(name) ||
      (name === "data-tn-app" && this.dataset.tnApp !== undefined) ||
      (name === "data-tn-standalone" && this.dataset.tnStandalone !== undefined)
    )
  }

  closest(_selector: string): FakeElement | null {
    return null
  }

  contains(_node: unknown): boolean {
    return false
  }
}

function createBus() {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  return {
    addEventListener(type: string, fn: (event: unknown) => void) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn)
    },
    emit(type: string, event: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event)
      }
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

describe("app-feel", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("appHtmlProps 导出稳定且 isStandaloneDisplay 支持多种独立窗口判定", () => {
    expect(appHtmlProps).toEqual({ "data-tn-app": "true" })
    expect(isStandaloneDisplay()).toBe(false)

    vi.stubGlobal("window", {
      matchMedia: (q: string) => ({
        matches: q === "(display-mode: standalone)",
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    expect(isStandaloneDisplay()).toBe(true)

    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    })
    vi.stubGlobal("navigator", { standalone: true })
    expect(isStandaloneDisplay()).toBe(true)
  })

  it("installAppFeel 拦截 Mod+S/P、非上传区文件拖入和图片链接幽灵拖拽，并在卸载时恢复", () => {
    const root = new FakeElement()
    const winBus = createBus()
    const docBus = createBus()

    vi.stubGlobal("HTMLElement", FakeElement)
    vi.stubGlobal("Node", FakeElement)
    vi.stubGlobal("document", {
      documentElement: root,
      addEventListener: docBus.addEventListener,
      removeEventListener: docBus.removeEventListener,
    })
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: winBus.addEventListener,
      removeEventListener: winBus.removeEventListener,
      getSelection: () => ({ isCollapsed: true, rangeCount: 0 }),
    })

    const stop = installAppFeel()
    expect(root.dataset.tnApp).toBe("true")
    expect(root.dataset.tnStandalone).toBeUndefined()

    // 未消费的文件 dragover / drop 应拦截并把 dropEffect 设为 none
    const overPrevent = vi.fn()
    const overEvent = {
      defaultPrevented: false,
      dataTransfer: { types: ["Files"], dropEffect: "copy" },
      preventDefault: overPrevent,
    }
    winBus.emit("dragover", overEvent)
    expect(overPrevent).toHaveBeenCalledTimes(1)
    expect(overEvent.dataTransfer.dropEffect).toBe("none")

    // 子组件已 defaultPrevented 的文件 dragover 不覆盖 dropEffect
    const handledOverPrevent = vi.fn()
    const handledOverEvent = {
      defaultPrevented: true,
      dataTransfer: { types: ["Files"], dropEffect: "copy" },
      preventDefault: handledOverPrevent,
    }
    winBus.emit("dragover", handledOverEvent)
    expect(handledOverPrevent).not.toHaveBeenCalled()
    expect(handledOverEvent.dataTransfer.dropEffect).toBe("copy")

    // Mod+S 与 Mod+P 拦截；带 Shift 或 Alt 的组合键不拦截
    const savePrevent = vi.fn()
    winBus.emit("keydown", {
      defaultPrevented: false,
      isComposing: false,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      key: "s",
      preventDefault: savePrevent,
    })
    expect(savePrevent).toHaveBeenCalledTimes(1)

    const shiftSavePrevent = vi.fn()
    winBus.emit("keydown", {
      defaultPrevented: false,
      isComposing: false,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      key: "s",
      preventDefault: shiftSavePrevent,
    })
    expect(shiftSavePrevent).not.toHaveBeenCalled()

    // 链接与图片默认拦截 dragstart
    const linkTarget = new FakeElement()
    linkTarget.closest = (sel: string) => (sel === "img, a" ? linkTarget : null)
    const dragPrevent = vi.fn()
    docBus.emit("dragstart", { defaultPrevented: false, target: linkTarget, preventDefault: dragPrevent })
    expect(dragPrevent).toHaveBeenCalledTimes(1)

    // 显式声明 draggable 的元素放行
    const draggableTarget = new FakeElement()
    draggableTarget.closest = (sel: string) => (sel.includes("draggable") ? draggableTarget : null)
    const draggablePrevent = vi.fn()
    docBus.emit("dragstart", { defaultPrevented: false, target: draggableTarget, preventDefault: draggablePrevent })
    expect(draggablePrevent).not.toHaveBeenCalled()

    stop()
    expect(root.dataset.tnApp).toBeUndefined()
    expect(winBus.count("keydown")).toBe(0)
    expect(winBus.count("dragover")).toBe(0)
    expect(docBus.count("dragstart")).toBe(0)
  })
})

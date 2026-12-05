import { afterEach, describe, expect, it, vi } from "vitest"
import { acquireBackDismiss, BACK_DISMISS_STATE_KEY } from "./back-dismiss"

interface FakeWindowHarness {
  stack: Array<{ state: unknown; url: string }>
  index: number
  pushCalls: number
  replaceCalls: number
  backCalls: number
  dispatchBack: () => void
  pushRoute: (state: unknown, url: string) => void
  restore: () => void
}

function installFakeWindow(initialState: unknown, initialUrl: string): FakeWindowHarness {
  const listeners = new Set<() => void>()
  const stack: Array<{ state: unknown; url: string }> = [{ state: initialState, url: initialUrl }]
  let index = 0

  const harness: FakeWindowHarness = {
    stack,
    index,
    pushCalls: 0,
    replaceCalls: 0,
    backCalls: 0,
    dispatchBack: () => {
      if (index > 0) {
        index -= 1
        harness.index = index
        for (const fn of [...listeners]) fn()
      }
    },
    pushRoute: (state: unknown, url: string) => {
      stack.splice(index + 1)
      stack.push({ state, url })
      index = stack.length - 1
      harness.index = index
    },
    restore: () => {},
  }

  const fakeWindow = {
    location: {
      get href() {
        return stack[index].url
      },
    },
    history: {
      get state() {
        return stack[index].state
      },
      pushState: (state: unknown, _title: string, url?: string | URL | null) => {
        harness.pushCalls += 1
        stack.splice(index + 1)
        stack.push({ state, url: url ? String(url) : stack[index].url })
        index = stack.length - 1
        harness.index = index
      },
      replaceState: (state: unknown, _title: string, url?: string | URL | null) => {
        harness.replaceCalls += 1
        stack[index] = { state, url: url ? String(url) : stack[index].url }
      },
      back: () => {
        harness.backCalls += 1
        harness.dispatchBack()
      },
    },
    addEventListener: (type: string, fn: () => void) => {
      if (type === "popstate") listeners.add(fn)
    },
    removeEventListener: (type: string, fn: () => void) => {
      if (type === "popstate") listeners.delete(fn)
    },
  }

  const origWindow = globalThis.window
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true })
  harness.restore = () => {
    if (origWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window")
    } else {
      Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true, writable: true })
    }
  }
  return harness
}

let activeHarness: FakeWindowHarness | null = null

afterEach(() => {
  vi.useRealTimers()
  activeHarness?.restore()
  activeHarness = null
})

describe("acquireBackDismiss", () => {
  it("打开时压入同 URL 哨兵并保留路由 state，按返回键仅关闭浮层且不额外回退", () => {
    activeHarness = installFakeWindow({ __TSR_index: 3, keep: true }, "https://app.test/t/demo/inbox/1")
    const onDismiss = vi.fn()

    const release = acquireBackDismiss(onDismiss)
    expect(activeHarness.pushCalls).toBe(1)
    expect(activeHarness.stack).toHaveLength(2)
    const topState = activeHarness.stack[1].state as Record<string, unknown>
    expect(topState.__TSR_index).toBe(3)
    expect(topState.keep).toBe(true)
    expect(typeof topState[BACK_DISMISS_STATE_KEY]).toBe("number")
    expect(activeHarness.stack[1].url).toBe("https://app.test/t/demo/inbox/1")

    // 模拟手机返回键消费哨兵。
    activeHarness.dispatchBack()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    release()
    expect(activeHarness.backCalls).toBe(0)
    expect(activeHarness.index).toBe(0)
  })

  it("主动关闭时延迟回退清理哨兵；若点击菜单项已触发路由跳转则跳过回退", () => {
    vi.useFakeTimers()
    activeHarness = installFakeWindow({ __TSR_index: 1 }, "https://app.test/t/demo/inbox/1")

    // 场景 1：点遮罩主动关闭，自动回退清理哨兵。
    const release1 = acquireBackDismiss(() => {})
    release1()
    vi.runAllTimers()
    expect(activeHarness.backCalls).toBe(1)
    expect(activeHarness.index).toBe(0)

    // 场景 2：点击菜单项跳转到新路由，跳过 history.back 避免误退新页面。
    activeHarness.backCalls = 0
    const release2 = acquireBackDismiss(() => {})
    activeHarness.pushRoute({ __TSR_index: 2 }, "https://app.test/t/demo/contacts/9")
    release2()
    vi.runAllTimers()
    expect(activeHarness.backCalls).toBe(0)
    expect(activeHarness.stack[activeHarness.index].url).toBe("https://app.test/t/demo/contacts/9")
  })

  it("连续切换浮层时原地 replaceState 复用哨兵，不产生冗余历史记录", () => {
    vi.useFakeTimers()
    activeHarness = installFakeWindow({ __TSR_index: 5 }, "https://app.test/t/demo/inbox/2")

    const releaseSheet = acquireBackDismiss(() => {})
    const firstId = (activeHarness.stack[activeHarness.index].state as Record<string, unknown>)[BACK_DISMISS_STATE_KEY]

    releaseSheet()
    const releaseModal = acquireBackDismiss(() => {})
    vi.runAllTimers()

    expect(activeHarness.pushCalls).toBe(1)
    expect(activeHarness.replaceCalls).toBe(1)
    expect(activeHarness.backCalls).toBe(0)
    expect(activeHarness.stack).toHaveLength(2)
    const secondId = (activeHarness.stack[activeHarness.index].state as Record<string, unknown>)[BACK_DISMISS_STATE_KEY]
    expect(secondId).not.toBe(firstId)

    releaseModal()
    vi.runAllTimers()
    expect(activeHarness.backCalls).toBe(1)
  })
})

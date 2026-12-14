import type { ActionIconProps, ButtonProps } from "@mantine/core"
import type { MouseEvent, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UIProvider } from "../theme/provider"
import { CopyAction, createCopyFeedback } from "./copy-action"

interface CapturedButton {
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void
  size?: unknown
  variant?: unknown
  color?: unknown
  disabled?: boolean
}

const mocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async (_text: string) => true),
  lastActionIcon: null as CapturedButton | null,
  lastButton: null as CapturedButton | null,
}))

vi.mock("../theme/context-menu/primitives", async () => {
  const actual = await vi.importActual<typeof import("../theme/context-menu/primitives")>(
    "../theme/context-menu/primitives",
  )
  return {
    ...actual,
    copyToClipboard: mocks.copyToClipboard,
  }
})

vi.mock("@mantine/core", async () => {
  const actual = await vi.importActual<typeof import("@mantine/core")>("@mantine/core")
  const OriginalActionIcon = actual.ActionIcon
  const OriginalButton = actual.Button
  const WrappedActionIcon = Object.assign(
    (props: ActionIconProps & { onClick?: (e: MouseEvent<HTMLButtonElement>) => void }) => {
      mocks.lastActionIcon = {
        onClick: props.onClick,
        size: props.size,
        variant: props.variant,
        color: props.color,
        disabled: props.disabled,
      }
      return <OriginalActionIcon {...props} />
    },
    OriginalActionIcon,
  ) as typeof actual.ActionIcon
  const WrappedButton = Object.assign(
    (props: ButtonProps & { onClick?: (e: MouseEvent<HTMLButtonElement>) => void }) => {
      mocks.lastButton = {
        onClick: props.onClick,
        size: props.size,
        variant: props.variant,
        color: props.color,
        disabled: props.disabled,
      }
      return <OriginalButton {...props} />
    },
    OriginalButton,
  ) as typeof actual.Button
  return { ...actual, ActionIcon: WrappedActionIcon, Button: WrappedButton }
})

function render(node: ReactNode): string {
  return renderToStaticMarkup(<UIProvider env="test">{node}</UIProvider>)
}

beforeEach(() => {
  mocks.copyToClipboard.mockReset()
  mocks.copyToClipboard.mockResolvedValue(true)
  mocks.lastActionIcon = null
  mocks.lastButton = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe("CopyAction", () => {
  it("默认 icon 形态渲染 ActionIcon、复制图标与内置文案，支持 alignInput 与自定义属性", () => {
    const html = render(<CopyAction value="sk-demo-123" />)
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="复制"')
    expect(html).toContain("tabler-icon-copy")
    expect(mocks.lastActionIcon?.variant).toBe("subtle")
    expect(mocks.lastActionIcon?.color).toBe("gray")
    expect(mocks.lastActionIcon?.size).toBe("sm")

    render(<CopyAction value="sk-demo-123" alignInput />)
    expect(mocks.lastActionIcon?.size).toBe("input-sm")

    const customHtml = render(
      <CopyAction value="sk-demo-123" alignInput size="xs" actionVariant="default" label="复制密钥" />,
    )
    expect(customHtml).toContain('aria-label="复制密钥"')
    expect(mocks.lastActionIcon?.size).toBe("input-xs")
    expect(mocks.lastActionIcon?.variant).toBe("default")
  })

  it("button 形态渲染带左侧图标的文字按钮并支持自定义变体与宽度", () => {
    const html = render(<CopyAction value="code-1\ncode-2" variant="button" label="复制全部" fullWidth />)
    expect(html).toContain('type="button"')
    expect(html).toContain("复制全部")
    expect(html).toContain("tabler-icon-copy")
    expect(mocks.lastButton?.variant).toBe("default")
    expect(mocks.lastButton?.size).toBe("xs")

    const disabledHtml = render(<CopyAction value="" variant="button" />)
    expect(disabledHtml).toContain("disabled")
    expect(mocks.lastButton?.disabled).toBe(true)
  })

  it("点击触发 copyToClipboard，支持 stopPropagation，禁用时不执行复制", async () => {
    render(<CopyAction value="https://example.com/hook" stopPropagation />)
    const stopPropagation = vi.fn()
    mocks.lastActionIcon?.onClick?.({ stopPropagation } as unknown as MouseEvent<HTMLButtonElement>)
    await Promise.resolve()
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(mocks.copyToClipboard).toHaveBeenCalledWith("https://example.com/hook")

    mocks.copyToClipboard.mockClear()
    render(<CopyAction value="secret" disabled />)
    mocks.lastActionIcon?.onClick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent<HTMLButtonElement>)
    await Promise.resolve()
    expect(mocks.copyToClipboard).not.toHaveBeenCalled()
  })

  it("复制成功后切换为已复制态并在 timeout 后复原，重复点击重置计时且销毁时清理定时器", async () => {
    vi.useFakeTimers()
    const states: boolean[] = []
    const onCopied = vi.fn()
    const onCopyFailed = vi.fn()
    const write = vi.fn(async (_text: string) => true)

    const ctrl = createCopyFeedback({
      timeout: 1500,
      write,
      onStateChange: (copied) => states.push(copied),
      onCopied,
      onCopyFailed,
    })

    // 首次复制成功进入已复制态，1000ms 时再次复制重置计时。
    await expect(ctrl.copy("token-1")).resolves.toBe(true)
    expect(write).toHaveBeenCalledWith("token-1")
    expect(states).toEqual([true])
    expect(onCopied).toHaveBeenCalledWith("token-1")

    vi.advanceTimersByTime(1000)
    expect(states).toEqual([true])

    await expect(ctrl.copy("token-2")).resolves.toBe(true)
    vi.advanceTimersByTime(1000)
    expect(states).toEqual([true, true])

    vi.advanceTimersByTime(500)
    expect(states).toEqual([true, true, false])

    // 复制失败时不进入已复制态并触发失败回调。
    write.mockResolvedValueOnce(false)
    await expect(ctrl.copy("token-3")).resolves.toBe(false)
    expect(states).toEqual([true, true, false])
    expect(onCopyFailed).toHaveBeenCalledWith("token-3")

    // 销毁后清除未触发定时器并忽略进行中的异步写入。
    let resolvePending!: (ok: boolean) => void
    write.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePending = resolve
        }),
    )
    const pending = ctrl.copy("token-4")
    ctrl.dispose()
    resolvePending(true)
    await expect(pending).resolves.toBe(false)
    vi.advanceTimersByTime(5000)
    expect(states).toEqual([true, true, false])
  })
})

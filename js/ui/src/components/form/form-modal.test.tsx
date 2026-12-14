import type { ModalProps } from "@mantine/core"
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { UIProvider } from "../../theme/provider"
import { FormModal, useFormModalClose } from "./form-modal"

interface CapturedConfirm {
  title?: ReactNode
  labels?: { confirm?: ReactNode; cancel?: ReactNode }
  confirmProps?: { color?: string }
  onConfirm?: () => void
  onCancel?: () => void
  onClose?: () => void
}

const state = vi.hoisted(() => ({
  modalCalls: [] as ModalProps[],
  confirmCalls: [] as CapturedConfirm[],
  unsavedGuardCalls: [] as boolean[],
}))

vi.mock("@mantine/core", async () => {
  const actual = await vi.importActual<typeof import("@mantine/core")>("@mantine/core")
  const MockModal = Object.assign(function MockModal(props: ModalProps): ReactNode {
    state.modalCalls.push(props)
    return props.opened ? <div data-mock-modal="true">{props.children}</div> : null
  }, actual.Modal)
  return { ...actual, Modal: MockModal }
})

vi.mock("@mantine/modals", async () => {
  const actual = await vi.importActual<typeof import("@mantine/modals")>("@mantine/modals")
  return {
    ...actual,
    modals: {
      ...actual.modals,
      openConfirmModal: vi.fn((opts: CapturedConfirm) => {
        state.confirmCalls.push(opts)
        return "confirm-modal"
      }),
    },
  }
})

vi.mock("./unsaved", async () => {
  const actual = await vi.importActual<typeof import("./unsaved")>("./unsaved")
  return {
    ...actual,
    useUnsavedGuard: (dirty: boolean, options?: Parameters<typeof actual.useUnsavedGuard>[1]) => {
      state.unsavedGuardCalls.push(dirty)
      return actual.useUnsavedGuard(dirty, options)
    },
  }
})

function CloseProbe({
  label = "probe",
  onCapture,
}: {
  label?: string
  onCapture: (fn: (() => void) | undefined) => void
}): ReactNode {
  onCapture(useFormModalClose())
  return <span>{label}</span>
}

function lastFormModalProps(): ModalProps {
  const found = state.modalCalls.find(
    (props) => (props as unknown as Record<string, unknown>)["data-form-modal"] === "true",
  )
  if (!found) throw new Error("FormModal did not render Modal")
  return found
}

async function renderInRouter(element: () => ReactNode): Promise<string> {
  state.modalCalls = []
  const rootRoute = createRootRoute({ component: element })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  await router.load()
  return renderToStaticMarkup(
    <UIProvider env="test">
      <RouterProvider router={router} />
    </UIProvider>,
  )
}

beforeEach(() => {
  state.modalCalls = []
  state.confirmCalls = []
  state.unsavedGuardCalls = []
})

describe("FormModal", () => {
  it("默认禁用点击遮罩关闭并透传常规 Modal 属性，同时允许显式覆写 closeOnClickOutside", async () => {
    const onClose = vi.fn()
    const html = await renderInRouter(() => (
      <FormModal opened onClose={onClose} title="编辑规则" size="lg" zIndex={350} data-form-modal="true">
        <span>表单正文</span>
      </FormModal>
    ))
    expect(html).toContain("表单正文")
    const props = lastFormModalProps()
    expect(props.closeOnClickOutside).toBe(false)
    expect(props.closeOnEscape).toBeUndefined()
    expect(props.withCloseButton).toBeUndefined()
    expect(props.title).toBe("编辑规则")
    expect(props.size).toBe("lg")
    expect(props.zIndex).toBe(350)

    await renderInRouter(() => (
      <FormModal opened onClose={onClose} closeOnClickOutside data-form-modal="true">
        <span>允许遮罩关闭</span>
      </FormModal>
    ))
    expect(lastFormModalProps().closeOnClickOutside).toBe(true)
  })

  it("dirty=false 时通过 Modal.onClose、render-prop 与 useFormModalClose 均直接关闭且不弹确认框", async () => {
    const onClose = vi.fn()
    let fromRenderProp: (() => void) | undefined
    let fromContext: (() => void) | undefined

    await renderInRouter(() => (
      <FormModal opened onClose={onClose} dirty={false} data-form-modal="true">
        {({ requestClose }) => {
          fromRenderProp = requestClose
          return (
            <CloseProbe
              label="子组件取消"
              onCapture={(fn) => {
                fromContext = fn
              }}
            />
          )
        }}
      </FormModal>
    ))

    expect(state.unsavedGuardCalls).toEqual([false])
    expect(fromRenderProp).toBeTypeOf("function")
    expect(fromContext).toBe(fromRenderProp)

    lastFormModalProps().onClose()
    fromRenderProp?.()
    fromContext?.()

    expect(state.confirmCalls).toHaveLength(0)
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it("dirty=true 时触发未保存确认弹窗：取消不关闭、确认后关闭，并在打开态激活路由离开守卫", async () => {
    const onClose = vi.fn()
    let requestCloseRef: (() => void) | undefined

    await renderInRouter(() => (
      <FormModal opened onClose={onClose} dirty data-form-modal="true">
        {({ requestClose }) => {
          requestCloseRef = requestClose
          return <span>已编辑</span>
        }}
      </FormModal>
    ))

    expect(state.unsavedGuardCalls).toEqual([true])

    // 第一次请求关闭后用户点击取消，弹窗保持打开。
    requestCloseRef?.()
    expect(state.confirmCalls).toHaveLength(1)
    expect(state.confirmCalls[0].title).toBe("放弃未保存的修改？")
    expect(state.confirmCalls[0].confirmProps?.color).toBe("red")
    // 确认框尚未关闭前重复触发不会叠加第二个确认框。
    lastFormModalProps().onClose()
    expect(state.confirmCalls).toHaveLength(1)

    state.confirmCalls[0].onCancel?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(onClose).not.toHaveBeenCalled()

    // 第二次请求关闭后用户确认放弃，调用 onClose。
    lastFormModalProps().onClose()
    expect(state.confirmCalls).toHaveLength(2)
    state.confirmCalls[1].onConfirm?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(onClose).toHaveBeenCalledTimes(1)

    // 弹窗未打开时即使 dirty=true 也不激活路由离开守卫。
    state.unsavedGuardCalls = []
    await renderInRouter(() => (
      <FormModal opened={false} onClose={onClose} dirty data-form-modal="true">
        <span>已关闭</span>
      </FormModal>
    ))
    expect(state.unsavedGuardCalls).toEqual([false])
  })

  it("busy=true 时锁定 Esc、遮罩关闭与关闭按钮，并拦截所有关闭请求", async () => {
    const onClose = vi.fn()
    let fromRenderProp: (() => void) | undefined
    let fromContext: (() => void) | undefined

    await renderInRouter(() => (
      <FormModal
        opened
        onClose={onClose}
        busy
        dirty
        closeOnClickOutside
        closeOnEscape
        withCloseButton
        data-form-modal="true"
      >
        {({ requestClose }) => {
          fromRenderProp = requestClose
          return (
            <CloseProbe
              label="提交中"
              onCapture={(fn) => {
                fromContext = fn
              }}
            />
          )
        }}
      </FormModal>
    ))

    const props = lastFormModalProps()
    expect(props.closeOnClickOutside).toBe(false)
    expect(props.closeOnEscape).toBe(false)
    expect(props.withCloseButton).toBe(false)

    props.onClose()
    fromRenderProp?.()
    fromContext?.()

    expect(state.confirmCalls).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()
  })

  it("useFormModalClose 在 FormModal 之外返回 undefined", async () => {
    let outside: (() => void) | undefined = () => {}
    await renderInRouter(() => (
      <CloseProbe
        label="outside"
        onCapture={(fn) => {
          outside = fn
        }}
      />
    ))
    expect(outside).toBeUndefined()
  })
})

// 表单/编辑类模态框容器（FormModal）：统一遮罩防误触、提交中关闭锁定、未保存脏态确认与子组件关闭上下文。

import { Modal, type ModalProps } from "@mantine/core"
import { createContext, type ReactNode, useCallback, useContext, useRef } from "react"
import { type UnsavedGuardOptions, useDirtyModalClose, useUnsavedGuard } from "./unsaved"

/** FormModalRenderHelpers 是 FormModal 子渲染函数收到的关闭辅助方法。 */
export interface FormModalRenderHelpers {
  /** 请求关闭弹窗；处理中自动忽略，存在未保存修改时先弹出确认框。 */
  requestClose: () => void
}

/** FormModalProps 是表单/编辑类模态框容器的配置项。 */
export interface FormModalProps extends Omit<ModalProps, "children"> {
  /** 是否正在提交或处理中；为 true 时锁定 Esc 与右上角关闭按钮，并拦截所有关闭请求，默认 false。 */
  busy?: boolean
  /** 表单是否有未保存修改；为 true 时关闭前弹出确认框，并在打开期间阻止路由离开，默认 false。 */
  dirty?: boolean
  /** 未保存确认弹窗与路由离开拦截的自定义文案或确认函数。 */
  unsavedOptions?: UnsavedGuardOptions
  /** 弹窗内容，或接收 `{ requestClose }` 的渲染函数。 */
  children?: ReactNode | ((helpers: FormModalRenderHelpers) => ReactNode)
}

const FormModalCloseContext = createContext<(() => void) | undefined>(undefined)

/**
 * useFormModalClose 返回外层 FormModal 的关闭请求函数（共享 busy 拦截与 dirty 确认逻辑）；
 * 在 FormModal 之外调用时返回 undefined。
 */
export function useFormModalClose(): (() => void) | undefined {
  return useContext(FormModalCloseContext)
}

/**
 * FormModal 封装表单/编辑类弹窗的统一交互约定：
 * - `closeOnClickOutside` 默认 false，防止填写中点击遮罩误关；
 * - `busy` 为 true 时锁定 Esc、遮罩关闭与关闭按钮，并忽略关闭请求；
 * - `dirty` 为 true 时通过 `useDirtyModalClose` 与 `useUnsavedGuard` 提供一致的未保存确认；
 * - 支持 render function 与 `useFormModalClose()` 让内部取消按钮复用同一套关闭逻辑。
 */
export function FormModal({
  opened,
  onClose,
  busy = false,
  dirty = false,
  unsavedOptions,
  closeOnClickOutside = false,
  closeOnEscape,
  withCloseButton,
  children,
  ...rest
}: FormModalProps): ReactNode {
  const busyRef = useRef(busy)
  busyRef.current = busy
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const confirmingRef = useRef(false)

  const dirtyClose = useDirtyModalClose(dirty, onClose, unsavedOptions)
  useUnsavedGuard(opened && dirty, unsavedOptions)

  const requestClose = useCallback(() => {
    if (busyRef.current || confirmingRef.current) return
    if (!dirtyRef.current) {
      void dirtyClose()
      return
    }
    confirmingRef.current = true
    void dirtyClose().finally(() => {
      confirmingRef.current = false
    })
  }, [dirtyClose])

  return (
    <Modal
      opened={opened}
      onClose={requestClose}
      closeOnClickOutside={busy ? false : closeOnClickOutside}
      closeOnEscape={busy ? false : closeOnEscape}
      withCloseButton={busy ? false : withCloseButton}
      {...rest}
    >
      <FormModalCloseContext.Provider value={requestClose}>
        {typeof children === "function" ? children({ requestClose }) : children}
      </FormModalCloseContext.Provider>
    </Modal>
  )
}

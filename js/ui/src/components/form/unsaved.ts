// 未保存修改确认：基于 useUnsavedChanges 接入 Mantine 确认弹窗，并提供弹窗关闭前的脏态拦截。

import { type ReactNode, useCallback, useRef } from "react"
import { useText } from "../../i18n/i18n"
import { confirm } from "../feedback"
import { type UnsavedChanges, useUnsavedChanges } from "./rules"

/** UnsavedGuardOptions 是未保存离开确认的选项。 */
export interface UnsavedGuardOptions {
  /** 确认弹窗标题，默认 tenon.unsaved.discard_title。 */
  title?: ReactNode
  /** 确认弹窗说明，默认 tenon.unsaved.discard；传入 null 时不显示说明文字。 */
  message?: ReactNode | null
  /** 确认按钮文案，默认 tenon.unsaved.discard_confirm。 */
  confirmLabel?: string
  /** 确认按钮是否标红，默认 true。 */
  danger?: boolean
  /** 同一路径下仅查询参数变化时是否放行，默认 true。 */
  ignoreSearch?: boolean
  /** 自定义确认函数；提供时替代框架内置 confirm()。 */
  confirm?: () => boolean | Promise<boolean>
}

/** DirtyModalCloseOptions 是脏态弹窗关闭确认的选项。 */
export type DirtyModalCloseOptions = Omit<UnsavedGuardOptions, "ignoreSearch">

/**
 * useUnsavedGuard 封装 useUnsavedChanges，默认接入框架 confirm() 弹窗与 tenon.unsaved.* 文案，
 * 同一路径下仅查询参数变化（如 ?tab=）默认不触发拦截。
 */
export function useUnsavedGuard(dirty: boolean, options: UnsavedGuardOptions = {}): UnsavedChanges {
  const t = useText()
  const ask =
    options.confirm ??
    (() =>
      confirm({
        title: options.title ?? t("tenon.unsaved.discard_title"),
        message: options.message === undefined ? t("tenon.unsaved.discard") : (options.message ?? undefined),
        confirmLabel: options.confirmLabel ?? t("tenon.unsaved.discard_confirm"),
        danger: options.danger ?? true,
      }))

  return useUnsavedChanges(dirty, {
    ignoreSearch: options.ignoreSearch ?? true,
    confirm: ask,
  })
}

/**
 * useDirtyModalClose 返回弹窗关闭处理函数 requestClose：
 * 未修改时直接调用 onClose；有未保存修改时先弹出 confirm() 确认，用户确认后再关闭。
 */
export function useDirtyModalClose(
  dirty: boolean,
  onClose: () => void,
  options: DirtyModalCloseOptions = {},
): () => Promise<void> {
  const t = useText()
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const optionsRef = useRef(options)
  optionsRef.current = options
  const tRef = useRef(t)
  tRef.current = t

  return useCallback(async () => {
    if (dirtyRef.current) {
      const opts = optionsRef.current
      const ok = opts.confirm
        ? await opts.confirm()
        : await confirm({
            title: opts.title ?? tRef.current("tenon.unsaved.discard_title"),
            message: opts.message === undefined ? tRef.current("tenon.unsaved.discard") : (opts.message ?? undefined),
            confirmLabel: opts.confirmLabel ?? tRef.current("tenon.unsaved.discard_confirm"),
            danger: opts.danger ?? true,
          })
      if (!ok) return
    }
    onCloseRef.current()
  }, [])
}

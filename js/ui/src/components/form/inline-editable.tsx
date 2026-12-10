// 就地编辑字段（InlineEditableField）：覆盖单行、多行、常驻编辑与点击编辑四种场景，
// 显式提供取消/保存操作条与快捷键（Enter / Cmd+Enter / Esc），不在失焦时自动保存。

import {
  Button,
  Group,
  Input,
  type InputVariant,
  type MantineSize,
  Stack,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
} from "@mantine/core"
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { useText } from "../../i18n/i18n"

/** InlineEditableDisplayContext 是 mode="click" 非编辑态自定义渲染函数收到的上下文。 */
export interface InlineEditableDisplayContext {
  /** 当前已保存的字段值。 */
  value: string
  /** 进入编辑态。 */
  startEdit: () => void
  /** 是否处于禁用状态。 */
  disabled: boolean
  /** 是否处于只读状态。 */
  readOnly: boolean
}

/** InlineEditableInputContext 是自定义输入控件（renderInput）收到的上下文。 */
export interface InlineEditableInputContext {
  /** 当前草稿值。 */
  value: string
  /** 更新草稿值。 */
  onChange: (next: string) => void
  /** 内置快捷键处理（单行 Enter / 多行 Cmd+Enter 提交，Escape 取消回滚）。 */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  /** 提交保存当前草稿。 */
  commit: () => Promise<void>
  /** 回滚草稿并退出编辑态。 */
  cancel: () => void
  /** 是否处于禁用或保存中状态。 */
  disabled: boolean
  /** 是否处于只读状态。 */
  readOnly: boolean
  /** 是否正在异步保存。 */
  saving: boolean
  /** 草稿是否相对外部值已发生变更。 */
  dirty: boolean
  /** 是否应自动聚焦（mode="click" 切入编辑态时为 true）。 */
  autoFocus: boolean
}

/** InlineEditableFieldProps 是就地编辑字段组件的配置项。 */
export interface InlineEditableFieldProps {
  /** 受控源值；外部值变化且当前未脏时同步草稿。 */
  value: string
  /** 保存回调；返回 Promise 时自动管理保存中 loading 状态，失败时保留草稿。 */
  onSave: (next: string) => Promise<void> | void
  /** 是否为多行文本域，默认 false（单行 TextInput）。 */
  multiline?: boolean
  /** 交互模式："always" 常驻输入控件（默认），"click" 展示文本、点击后切入编辑态。 */
  mode?: "always" | "click"
  /** 保存前是否去除首尾空白，默认 true。 */
  trim?: boolean
  /** 是否允许保存空白值，默认 true；为 false 时空白禁止保存。 */
  allowEmpty?: boolean
  /** 字段标签。 */
  label?: ReactNode
  /** 输入占位提示，同时作为 mode="click" 空值时的占位文字。 */
  placeholder?: string
  /** 是否禁用编辑交互。 */
  disabled?: boolean
  /** 是否只读。 */
  readOnly?: boolean
  /** 多行模式最小行数，默认 2。 */
  minRows?: number
  /** 多行模式最大行数，默认 6。 */
  maxRows?: number
  /** 最大字符数。 */
  maxLength?: number
  /** 输入控件尺寸。 */
  size?: MantineSize
  /** 输入控件样式变体。 */
  variant?: InputVariant
  /** 保存按钮文案，默认 tenon.common.save。 */
  saveLabel?: ReactNode
  /** 取消按钮文案，默认 tenon.common.cancel。 */
  cancelLabel?: ReactNode
  /** 输入控件的无障碍名称。 */
  "aria-label"?: string
  /** 附加外层容器类名。 */
  className?: string
  /** mode="click" 非编辑态自定义展示渲染。 */
  renderDisplay?: (ctx: InlineEditableDisplayContext) => ReactNode
  /** 自定义编辑控件渲染（如 NumberInput），复用脏态管理、快捷键与取消/保存操作条。 */
  renderInput?: (ctx: InlineEditableInputContext) => ReactNode
}

/**
 * InlineEditableField 提供统一的就地编辑交互：
 * - 单行按 Enter（忽略输入法组词态）提交，多行按 Cmd/Ctrl+Enter 提交；
 * - 按 Escape 阻止冒泡、回滚草稿并退出焦点与编辑态；
 * - 仅在脏态渲染取消与保存按钮，异步保存期间锁定防重入，保存失败保留草稿。
 */
export function InlineEditableField({
  value,
  onSave,
  multiline = false,
  mode = "always",
  trim = true,
  allowEmpty = true,
  label,
  placeholder,
  disabled = false,
  readOnly = false,
  minRows = 2,
  maxRows = 6,
  maxLength,
  size,
  variant,
  saveLabel,
  cancelLabel,
  "aria-label": ariaLabel,
  className,
  renderDisplay,
  renderInput,
}: InlineEditableFieldProps): ReactNode {
  const t = useText()
  const [draft, setDraft] = useState(value)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)

  const prevValueRef = useRef(value)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const valueRef = useRef(value)
  valueRef.current = value
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const savingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 外部受控值变化且当前未脏时同步草稿，避免后台刷新覆盖正在输入的草稿。
  useEffect(() => {
    const prev = prevValueRef.current
    if (value === prev) return
    const wasDirty = draftRef.current !== prev
    prevValueRef.current = value
    if (!wasDirty) {
      setDraft(value)
    }
  }, [value])

  useEffect(() => {
    if ((disabled || readOnly) && editing) {
      setEditing(false)
    }
  }, [disabled, editing, readOnly])

  const interactive = !disabled && !readOnly
  const dirty = draft !== value
  const normalizedDraft = trim ? draft.trim() : draft
  const normalizedValue = trim ? value.trim() : value
  const canSave =
    interactive && !saving && normalizedDraft !== normalizedValue && (allowEmpty || normalizedDraft !== "")

  const startEdit = useCallback(() => {
    if (!interactive) return
    setEditing(true)
  }, [interactive])

  const cancel = useCallback(() => {
    if (savingRef.current) return
    setDraft(valueRef.current)
    setEditing(false)
  }, [])

  const commit = useCallback(async () => {
    if (savingRef.current || !interactive) return
    const next = trim ? draftRef.current.trim() : draftRef.current
    const currentNormalized = trim ? valueRef.current.trim() : valueRef.current
    if (next === currentNormalized) {
      setDraft(valueRef.current)
      if (mode === "click") setEditing(false)
      return
    }
    if (!allowEmpty && next === "") return
    savingRef.current = true
    setSaving(true)
    try {
      await onSaveRef.current(next)
      if (mountedRef.current) {
        setDraft(next)
        if (mode === "click") setEditing(false)
      }
    } catch {
      // 保存失败时保留草稿与编辑态，由调用方呈现错误提示。
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }, [allowEmpty, interactive, mode, trim])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        cancel()
        if (e.currentTarget instanceof HTMLElement) {
          e.currentTarget.blur()
        }
        return
      }
      if (e.nativeEvent.isComposing) return
      if (!multiline && e.key === "Enter") {
        e.preventDefault()
        void commit()
      } else if (multiline && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault()
        void commit()
      }
    },
    [cancel, commit, multiline],
  )

  const rootClass = className ? `tn-inline-editable ${className}` : "tn-inline-editable"

  if (mode === "click" && !editing) {
    const displayContent = renderDisplay ? (
      renderDisplay({ value, startEdit, disabled, readOnly })
    ) : interactive ? (
      <UnstyledButton type="button" className="tn-inline-editable-display" aria-label={ariaLabel} onClick={startEdit}>
        <Text
          size={size ?? "sm"}
          c={value ? undefined : "dimmed"}
          style={{ whiteSpace: multiline ? "pre-wrap" : undefined, overflowWrap: "anywhere" }}
        >
          {value || placeholder || "—"}
        </Text>
      </UnstyledButton>
    ) : (
      <Text
        size={size ?? "sm"}
        c={value ? undefined : "dimmed"}
        className="tn-inline-editable-static"
        style={{ whiteSpace: multiline ? "pre-wrap" : undefined, overflowWrap: "anywhere" }}
      >
        {value || placeholder || "—"}
      </Text>
    )

    if (label !== undefined) {
      return (
        <Input.Wrapper label={label} size={size} className={rootClass}>
          {displayContent}
        </Input.Wrapper>
      )
    }
    return <div className={rootClass}>{displayContent}</div>
  }

  const inputDisabled = disabled || saving
  const autoFocus = mode === "click" && editing
  const showActions = interactive && dirty && (mode === "always" || editing)

  const inputNode = renderInput ? (
    renderInput({
      value: draft,
      onChange: setDraft,
      onKeyDown: handleKeyDown,
      commit,
      cancel,
      disabled: inputDisabled,
      readOnly,
      saving,
      dirty,
      autoFocus,
    })
  ) : multiline ? (
    <Textarea
      label={label}
      value={draft}
      placeholder={placeholder}
      disabled={inputDisabled}
      readOnly={readOnly}
      autosize
      autoFocus={autoFocus}
      minRows={minRows}
      maxRows={maxRows}
      maxLength={maxLength}
      size={size}
      variant={variant}
      aria-label={ariaLabel}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={handleKeyDown}
    />
  ) : (
    <TextInput
      label={label}
      value={draft}
      placeholder={placeholder}
      disabled={inputDisabled}
      readOnly={readOnly}
      autoFocus={autoFocus}
      maxLength={maxLength}
      size={size}
      variant={variant}
      aria-label={ariaLabel}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={handleKeyDown}
    />
  )

  return (
    <Stack gap={6} className={rootClass}>
      {renderInput && label !== undefined ? (
        <Input.Wrapper label={label} size={size}>
          {inputNode}
        </Input.Wrapper>
      ) : (
        inputNode
      )}
      {showActions && (
        <Group justify="flex-end" gap="xs">
          <Button size="xs" variant="subtle" color="gray" disabled={saving} onClick={cancel}>
            {cancelLabel ?? t("tenon.common.cancel")}
          </Button>
          <Button size="xs" variant="filled" loading={saving} disabled={!canSave} onClick={() => void commit()}>
            {saveLabel ?? t("tenon.common.save")}
          </Button>
        </Group>
      )}
    </Stack>
  )
}

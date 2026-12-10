// 搜索框（SearchInput）：封装统一的搜索图标、清除按钮、Esc 清空、防抖与输入法保护回车提交。

import { CloseButton, type CloseButtonProps, TextInput, type TextInputProps } from "@mantine/core"
import { IconSearch } from "@tabler/icons-react"
import { type ChangeEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { useText } from "../i18n/i18n"

/** SearchInputProps 是统一搜索框组件的配置项。 */
export interface SearchInputProps extends Omit<TextInputProps, "value" | "defaultValue" | "onChange" | "onSubmit"> {
  /** 受控搜索关键词。 */
  value: string
  /** 搜索关键词变更回调；配置 debounce 时在防抖后触发，清空时立即触发空串。 */
  onChange: (next: string) => void
  /** 可选防抖延迟（毫秒）；未设置或 <= 0 时同步受控回调。 */
  debounce?: number
  /** 按回车提交搜索的回调（自动忽略输入法组词态）。 */
  onSubmit?: (value: string) => void
  /** 清除按钮的无障碍标签，默认 tenon.common.clear_search。 */
  clearLabel?: string
  /** 清除按钮尺寸，默认 "xs"。 */
  clearButtonSize?: CloseButtonProps["size"]
  /** 左侧搜索图标像素大小，默认 14。 */
  iconSize?: number
}

/**
 * SearchInput 基于 Mantine TextInput（默认 variant="filled"）封装统一搜索交互：
 * 左侧内置搜索图标，有值时右侧显示清除按钮，按 Escape 阻止冒泡并立即清空，
 * 支持可选防抖与带输入法保护的回车提交。
 */
export function SearchInput({
  value,
  onChange,
  debounce,
  onSubmit,
  clearLabel,
  clearButtonSize = "xs",
  iconSize = 14,
  variant = "filled",
  leftSection,
  rightSection,
  disabled,
  readOnly,
  onKeyDown,
  ...rest
}: SearchInputProps): ReactNode {
  const t = useText()
  const useDebounce = typeof debounce === "number" && debounce > 0

  const [draft, setDraft] = useState(value)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const lastEmittedRef = useRef(value)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  useEffect(() => cancelTimer, [cancelTimer])

  // 外部受控值发生变化时同步草稿并取消未触发的防抖计时器。
  useEffect(() => {
    if (!useDebounce) {
      lastEmittedRef.current = value
      setDraft(value)
      return
    }
    if (value !== lastEmittedRef.current) {
      cancelTimer()
      lastEmittedRef.current = value
      setDraft(value)
    }
  }, [cancelTimer, useDebounce, value])

  const displayValue = useDebounce ? draft : value

  const clear = useCallback(() => {
    cancelTimer()
    setDraft("")
    lastEmittedRef.current = ""
    onChangeRef.current("")
  }, [cancelTimer])

  const handleChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const next = e.currentTarget.value
      if (!useDebounce) {
        lastEmittedRef.current = next
        onChangeRef.current(next)
        return
      }
      setDraft(next)
      cancelTimer()
      // 清空输入时零延迟立即触发回调。
      if (next === "") {
        lastEmittedRef.current = ""
        onChangeRef.current("")
        return
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined
        lastEmittedRef.current = next
        onChangeRef.current(next)
      }, debounce)
    },
    [cancelTimer, debounce, useDebounce],
  )

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(e)
      if (e.defaultPrevented) return
      if (e.key === "Escape" && displayValue && !disabled && !readOnly) {
        e.stopPropagation()
        clear()
        return
      }
      if (e.key === "Enter" && onSubmitRef.current && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (useDebounce) {
          cancelTimer()
          if (displayValue !== lastEmittedRef.current) {
            lastEmittedRef.current = displayValue
            onChangeRef.current(displayValue)
          }
        }
        onSubmitRef.current(displayValue)
      }
    },
    [cancelTimer, clear, disabled, displayValue, onKeyDown, readOnly, useDebounce],
  )

  const resolvedRightSection =
    rightSection !== undefined ? (
      rightSection
    ) : displayValue && !disabled && !readOnly ? (
      <CloseButton size={clearButtonSize} aria-label={clearLabel ?? t("tenon.common.clear_search")} onClick={clear} />
    ) : undefined

  return (
    <TextInput
      variant={variant}
      value={displayValue}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      disabled={disabled}
      readOnly={readOnly}
      leftSection={leftSection !== undefined ? leftSection : <IconSearch size={iconSize} stroke={1.6} />}
      rightSection={resolvedRightSection}
      {...rest}
    />
  )
}

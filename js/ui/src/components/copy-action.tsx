// 剪贴板复制动作组件（CopyAction）：封装 copyToClipboard、已复制绿勾反馈与自动复原计时，支持图标与按钮两种形态。

import {
  ActionIcon,
  type ActionIconProps,
  Button,
  type ButtonProps,
  type MantineColor,
  type MantineSize,
  Tooltip,
  type TooltipProps,
} from "@mantine/core"
import { IconCheck, IconCopy } from "@tabler/icons-react"
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { useText } from "../i18n/i18n"
import { copyToClipboard } from "../theme/context-menu/primitives"

/** CopyFeedbackController 管理剪贴板复制执行、已复制状态自动复原与销毁清理。 */
export interface CopyFeedbackController {
  /** 将文本写入剪贴板；成功后切换为已复制状态并在超时后复原。 */
  copy: (value: string) => Promise<boolean>
  /** 清理复原定时器并忽略尚未结束的异步复制结果。 */
  dispose: () => void
}

/**
 * createCopyFeedback 创建复制反馈状态控制器：
 * 写入成功后触发 `onStateChange(true)` 与 `onCopied`，并在 `timeout` 毫秒后恢复为 false；
 * 连续点击会重置计时，销毁后清除定时器且不再回调。
 */
export function createCopyFeedback(options: {
  timeout: number | (() => number)
  write?: (text: string) => Promise<boolean>
  onStateChange: (copied: boolean) => void
  onCopied?: (value: string) => void
  onCopyFailed?: (value: string) => void
}): CopyFeedbackController {
  const write = options.write ?? copyToClipboard
  const timeoutOption = options.timeout
  const resolveTimeout = typeof timeoutOption === "function" ? timeoutOption : () => timeoutOption
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  return {
    async copy(value: string): Promise<boolean> {
      if (disposed || !value) return false
      const ok = await write(value)
      if (disposed) return false
      if (!ok) {
        options.onCopyFailed?.(value)
        return false
      }
      clearTimer()
      options.onStateChange(true)
      options.onCopied?.(value)
      const ms = resolveTimeout()
      if (ms > 0) {
        timer = setTimeout(() => {
          timer = undefined
          if (!disposed) options.onStateChange(false)
        }, ms)
      }
      return true
    },
    dispose() {
      disposed = true
      clearTimer()
    },
  }
}

/** CopyActionProps 是剪贴板复制动作组件的配置项。 */
export interface CopyActionProps {
  /** 要复制到剪贴板的文本内容。 */
  value: string
  /** 展示形态："icon" 为图标按钮加 Tooltip（默认），"button" 为带图标的文字按钮。 */
  variant?: "icon" | "button"
  /** 未复制时的文案（icon 形态作 Tooltip 与默认无障碍标签，button 形态作按钮文字），默认 tenon.common.copy。 */
  label?: string
  /** 复制成功后的提示文案，默认 tenon.common.copied。 */
  copiedLabel?: string
  /** 自定义无障碍标签，默认使用当前展示文案（已复制时为 copiedLabel，否则为 label）。 */
  ariaLabel?: string
  /** 已复制状态持续时长（毫秒），默认 1500。 */
  timeout?: number
  /** 按钮尺寸；icon 形态默认 "sm"（alignInput 为 true 时默认 "input-sm"），button 形态默认 "xs"。 */
  size?: MantineSize | (string & {})
  /** 图标像素尺寸，默认按形态与尺寸自动匹配。 */
  iconSize?: number
  /** icon 形态是否贴合输入框高度（自动映射为 input-xs/input-sm 等尺寸），默认 false。 */
  alignInput?: boolean
  /** icon 形态下 ActionIcon 的外观变体，默认 "subtle"。 */
  actionVariant?: ActionIconProps["variant"]
  /** button 形态下 Button 的外观变体，默认 "default"。 */
  buttonVariant?: ButtonProps["variant"]
  /** 未复制时的主题色；icon 形态默认 "gray"，button 形态默认跟随变体。 */
  color?: MantineColor
  /** icon 形态下 Tooltip 弹出位置，默认 "top"。 */
  tooltipPosition?: TooltipProps["position"]
  /** icon 形态下是否展示 Tooltip，默认 true。 */
  withTooltip?: boolean
  /** 是否禁用按钮；当 value 为空串时也会自动禁用。 */
  disabled?: boolean
  /** 点击时是否阻止事件冒泡（如放在可点击行或卡片内），默认 false。 */
  stopPropagation?: boolean
  /** button 形态下是否占满容器宽度，默认 false。 */
  fullWidth?: boolean
  /** 复制成功后的回调。 */
  onCopied?: (value: string) => void
  /** 复制失败后的回调。 */
  onCopyFailed?: (value: string) => void
  /** 自定义类名。 */
  className?: string
}

const INPUT_ALIGN_SIZES = new Set(["xs", "sm", "md", "lg", "xl"])

function resolveActionSize(size: CopyActionProps["size"], alignInput: boolean): ActionIconProps["size"] {
  if (!alignInput) return size ?? "sm"
  if (!size) return "input-sm"
  return INPUT_ALIGN_SIZES.has(size) ? `input-${size}` : size
}

/**
 * CopyAction 提供全站统一的剪贴板复制交互：
 * 底层调用 `copyToClipboard`（支持非安全上下文降级），成功后展示绿色勾选与已复制文案并在超时后自动复原。
 */
export function CopyAction({
  value,
  variant = "icon",
  label,
  copiedLabel,
  ariaLabel,
  timeout = 1500,
  size,
  iconSize,
  alignInput = false,
  actionVariant = "subtle",
  buttonVariant = "default",
  color,
  tooltipPosition = "top",
  withTooltip = true,
  disabled = false,
  stopPropagation = false,
  fullWidth = false,
  onCopied,
  onCopyFailed,
  className,
}: CopyActionProps): ReactNode {
  const t = useText()
  const [copied, setCopied] = useState(false)
  const isDisabled = disabled || value.length === 0

  const optionsRef = useRef({ timeout, onCopied, onCopyFailed })
  optionsRef.current = { timeout, onCopied, onCopyFailed }

  const controllerRef = useRef<CopyFeedbackController | null>(null)
  const getController = useCallback(() => {
    if (!controllerRef.current) {
      controllerRef.current = createCopyFeedback({
        timeout: () => optionsRef.current.timeout,
        onStateChange: setCopied,
        onCopied: (v) => optionsRef.current.onCopied?.(v),
        onCopyFailed: (v) => optionsRef.current.onCopyFailed?.(v),
      })
    }
    return controllerRef.current
  }, [])

  // 组件卸载时清理未触发的复原定时器并忽略尚未完成的异步写入。
  useEffect(() => {
    return () => {
      controllerRef.current?.dispose()
      controllerRef.current = null
    }
  }, [])

  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      if (stopPropagation) e.stopPropagation()
      if (isDisabled) return
      void getController().copy(value)
    },
    [getController, isDisabled, stopPropagation, value],
  )

  const idleText = label ?? t("tenon.common.copy")
  const doneText = copiedLabel ?? t("tenon.common.copied")
  const currentText = copied ? doneText : idleText
  const resolvedAriaLabel = ariaLabel ?? currentText

  if (variant === "button") {
    const resolvedIconSize = iconSize ?? 15
    const icon = copied ? (
      <IconCheck size={resolvedIconSize} stroke={1.6} />
    ) : (
      <IconCopy size={resolvedIconSize} stroke={1.6} />
    )
    return (
      <Button
        type="button"
        variant={buttonVariant}
        size={size ?? "xs"}
        color={copied ? "green" : color}
        leftSection={icon}
        disabled={isDisabled}
        fullWidth={fullWidth}
        aria-label={ariaLabel}
        className={className}
        onClick={handleClick}
      >
        {currentText}
      </Button>
    )
  }

  const resolvedIconSize = iconSize ?? (size === "xs" ? 14 : 16)
  const icon = copied ? (
    <IconCheck size={resolvedIconSize} stroke={1.6} />
  ) : (
    <IconCopy size={resolvedIconSize} stroke={1.6} />
  )
  const actionButton = (
    <ActionIcon
      type="button"
      variant={actionVariant}
      size={resolveActionSize(size, alignInput)}
      color={copied ? "green" : (color ?? "gray")}
      disabled={isDisabled}
      aria-label={resolvedAriaLabel}
      className={className}
      onClick={handleClick}
    >
      {icon}
    </ActionIcon>
  )

  if (!withTooltip) return actionButton
  return (
    <Tooltip label={currentText} position={tooltipPosition} openDelay={200}>
      {actionButton}
    </Tooltip>
  )
}

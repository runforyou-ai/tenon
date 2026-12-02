// 响应式浮层面板（ResponsivePanel）：桌面端渲染为锚定触发元素的 Popover，手机端自动升级为 BottomSheet。

import { Popover, type PopoverProps } from "@mantine/core"
import { cloneElement, isValidElement, type MouseEvent, type ReactElement, type ReactNode } from "react"
import { useNarrow } from "../app/layout"
import { BottomSheet } from "./bottom-sheet"

/** ResponsivePanel 渲染上下文。 */
export interface ResponsivePanelContext {
  opened: boolean
  mobile: boolean
  close: () => void
}

/** ResponsivePanel 的选项。 */
export interface ResponsivePanelProps {
  opened: boolean
  onChange: (opened: boolean) => void
  /** 触发元素或渲染函数；传入元素时自动绑定点击切换，传入函数时通过 toggle 绑定触发交互。 */
  target: ReactNode | ((ctx: { opened: boolean; toggle: () => void }) => ReactNode)
  /** 手机端底部抽屉标题。 */
  title?: ReactNode
  /** 手机端底部抽屉顶栏右侧扩展区。 */
  headerRight?: ReactNode
  /** 手机端底部抽屉吸底操作区（桌面端可自行放入面板正文底部或通过内容区展示）。 */
  footer?: ReactNode
  /** 桌面端 Popover 宽度。 */
  width?: number | string
  /** 桌面端 Popover 弹出方向，默认 "bottom-end"。 */
  position?: PopoverProps["position"]
  /** 手机断点媒体查询，默认 "(max-width: 47.99em)"。 */
  mobileQuery?: string | false
  /** 桌面端 Popover 内边距，默认 "sm"。 */
  dropdownPadding?: string | number
  /** 获取桌面端 Popover 下拉根节点的回调（用于嵌套下拉框定位）。 */
  dropdownRef?: (node: HTMLDivElement | null) => void
  children: ReactNode | ((ctx: ResponsivePanelContext) => ReactNode)
}

/** 响应式浮层面板：一份内容，桌面用 Popover、手机用 BottomSheet。 */
export function ResponsivePanel({
  opened,
  onChange,
  target,
  title,
  headerRight,
  footer,
  width = 320,
  position = "bottom-end",
  mobileQuery = "(max-width: 47.99em)",
  dropdownPadding = "sm",
  dropdownRef,
  children,
}: ResponsivePanelProps): ReactNode {
  const mobile = useNarrow(mobileQuery)
  const close = () => onChange(false)
  const toggle = () => onChange(!opened)
  const content = typeof children === "function" ? children({ opened, mobile, close }) : children

  const renderTrigger = () => {
    if (typeof target === "function") return target({ opened, toggle })
    if (isValidElement<{ onClick?: (e: MouseEvent) => void }>(target)) {
      return cloneElement(target as ReactElement<{ onClick?: (e: MouseEvent) => void }>, {
        onClick: (e: MouseEvent) => {
          target.props.onClick?.(e)
          if (!e.defaultPrevented) toggle()
        },
      })
    }
    return target
  }

  if (mobile) {
    return (
      <>
        {renderTrigger()}
        <BottomSheet opened={opened} onClose={close} title={title} headerRight={headerRight} footer={footer}>
          {content}
        </BottomSheet>
      </>
    )
  }

  return (
    <Popover opened={opened} onChange={onChange} position={position} width={width} shadow="md" withinPortal>
      <Popover.Target>{renderTrigger()}</Popover.Target>
      <Popover.Dropdown ref={dropdownRef} p={dropdownPadding}>
        {content}
      </Popover.Dropdown>
    </Popover>
  )
}

// 介质无关的动作菜单（ActionMenu）：接收语义化菜单描述，桌面端渲染为下拉 Menu，手机端渲染为支持子菜单钻取的底部动作表。

import { Menu, type MenuProps } from "@mantine/core"
import {
  cloneElement,
  isValidElement,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useMemo,
  useState,
} from "react"
import { useNarrow } from "../app/layout"
import {
  CONTEXT_MENU_PRIORITY,
  ContextMenuDropdownContent,
  type ContextMenuEntry,
  type ContextMenuSection,
  ContextMenuSheet,
  normalizeContextMenu,
} from "../theme/context-menu"

/** ActionMenu 的选项。 */
export interface ActionMenuProps {
  /** 触发菜单的元素。 */
  trigger: ReactNode
  /** 结构化分组列表（与 entries 二选一或同时传入）。 */
  sections?: readonly ContextMenuSection[]
  /** 扁平动作列表，自动归入主操作段。 */
  entries?: readonly ContextMenuEntry[]
  /** 手机端底部动作表标题。 */
  title?: ReactNode
  /** 桌面端菜单弹出方向，默认 "bottom-end"。 */
  position?: MenuProps["position"]
  /** 手机断点媒体查询，默认 "(max-width: 47.99em)"。 */
  mobileQuery?: string | false
}

/** 响应式动作菜单：一份动作声明，在桌面为下拉菜单、在手机为底部动作表。 */
export function ActionMenu({
  trigger,
  sections,
  entries,
  title,
  position = "bottom-end",
  mobileQuery = "(max-width: 47.99em)",
}: ActionMenuProps): ReactNode {
  const mobile = useNarrow(mobileQuery)
  const [opened, setOpened] = useState(false)

  const normalized = useMemo(() => {
    const list: ContextMenuSection[] = []
    if (sections?.length) list.push(...sections)
    if (entries?.length) {
      list.push({ id: "actions", priority: CONTEXT_MENU_PRIORITY.primary, entries })
    }
    return list.length > 0 ? normalizeContextMenu([{ sections: list }]) : []
  }, [sections, entries])

  if (normalized.length === 0) return null

  if (mobile) {
    const mobileTrigger = isValidElement<{ onClick?: (e: MouseEvent) => void }>(trigger)
      ? cloneElement(trigger as ReactElement<{ onClick?: (e: MouseEvent) => void }>, {
          onClick: (e: MouseEvent) => {
            trigger.props.onClick?.(e)
            if (!e.defaultPrevented) setOpened(true)
          },
        })
      : trigger
    return (
      <>
        {mobileTrigger}
        <ContextMenuSheet opened={opened} sections={normalized} title={title} onClose={() => setOpened(false)} />
      </>
    )
  }

  return (
    <Menu opened={opened} onChange={setOpened} position={position} withinPortal>
      <Menu.Target>{trigger}</Menu.Target>
      <ContextMenuDropdownContent sections={normalized} close={() => setOpened(false)} />
    </Menu>
  )
}

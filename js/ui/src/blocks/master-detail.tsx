// 主从双栏与栈式导航容器（MasterDetail）：
// 桌面端并排展示可调宽的主列表栏与详情栏；窄屏与手机端切为单栏栈，使用 React Activity 保活列表状态与滚动位置，并在进入详情时自动隐藏手机底部栏。

import { Box } from "@mantine/core"
import { Activity, type ReactNode, type UIEvent, useCallback, useLayoutEffect, useRef } from "react"
import { useHideMobileNav, useNarrow, useNavControl } from "../app/layout"
import { Pane, type PaneResizeOptions } from "./pane"

/** MasterDetail 的选项。 */
export interface MasterDetailProps {
  /** 当前是否已打开详情页（例如路由存在 $id 参数）。 */
  hasDetail: boolean
  /** 左侧主栏内容（通常是列表面板）。 */
  master: ReactNode
  /** 右侧详情内容（通常是 <Outlet />）。 */
  detail: ReactNode
  /** 桌面端主栏固定宽度；传入 masterResizable 时由可调宽状态接管。 */
  masterWidth?: number | string
  /** 桌面端主栏可拖拽调宽配置，传 false 关闭拖拽；默认 { defaultWidth: 320, min: 260, max: 420 }。 */
  masterResizable?: Omit<PaneResizeOptions, "side"> | false
  /** 窄屏切换为单栏栈的媒体查询；默认 "(max-width: 56.24em)"（小于 900px），传 false 关闭单栏栈切换。 */
  compactQuery?: string | false
  /** 手机端进入详情态时自动隐藏底部导航栏，默认 true。 */
  hideMobileNavOnDetail?: boolean
  className?: string
}

/** 主从分栏容器：桌面并排分栏，窄屏与手机单栏下钻并保活列表滚动位置。 */
export function MasterDetail({
  hasDetail,
  master,
  detail,
  masterWidth = 320,
  masterResizable,
  compactQuery = "(max-width: 56.24em)",
  hideMobileNavOnDetail = true,
  className,
}: MasterDetailProps): ReactNode {
  const nav = useNavControl()
  const queriedCompact = useNarrow(compactQuery)
  const isCompact = compactQuery === false ? false : Boolean(nav?.mobile) || queriedCompact

  useHideMobileNav(isCompact && hideMobileNavOnDetail && hasDetail)

  const scrollMap = useRef(new Map<HTMLElement, number>())

  const onScrollCapture = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (!isCompact || hasDetail) return
      const target = e.target
      if (target instanceof HTMLElement) {
        scrollMap.current.set(target, target.scrollTop)
      }
    },
    [hasDetail, isCompact],
  )

  useLayoutEffect(() => {
    if (!isCompact || hasDetail) return
    for (const [node, saved] of scrollMap.current) {
      if (!node.isConnected) {
        scrollMap.current.delete(node)
        continue
      }
      if (node.scrollTop !== saved) {
        node.scrollTop = saved
      }
    }
  }, [hasDetail, isCompact])

  if (isCompact) {
    return (
      <Box
        className={className ? `tn-master-detail ${className}` : "tn-master-detail"}
        data-compact="true"
        data-detail={hasDetail || undefined}
      >
        <Activity mode={hasDetail ? "hidden" : "visible"}>
          <div className="tn-master-detail-master" onScrollCapture={onScrollCapture}>
            {master}
          </div>
        </Activity>
        {hasDetail && <Box className="tn-master-detail-detail">{detail}</Box>}
      </Box>
    )
  }

  const resizable =
    masterResizable === false
      ? false
      : ({
          defaultWidth: 320,
          min: 260,
          max: 420,
          ...masterResizable,
          side: "right",
        } satisfies PaneResizeOptions)

  return (
    <Box className={className ? `tn-master-detail ${className}` : "tn-master-detail"}>
      <Pane width={resizable ? undefined : masterWidth} border="right" resizable={resizable}>
        {master}
      </Pane>
      <Box className="tn-master-detail-detail">{detail}</Box>
    </Box>
  )
}

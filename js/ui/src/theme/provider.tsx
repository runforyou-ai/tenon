// UIProvider：安装 Mantine 的主题、通知、对话框、上下文菜单和图标。放在 AppRoot 之外（或 Start 的根文档中）。

import { useOs } from "@mantine/hooks"
import { ModalsProvider } from "@mantine/modals"
import { Notifications, type NotificationsProps, notifications } from "@mantine/notifications"
import { type ReactNode, useCallback } from "react"
import { useText } from "../i18n/i18n"
import { type AppFeelOptions, AppFeelSync } from "./app-feel"
import { type ContextMenuMode, type ContextMenuOptions, ContextMenuProvider, formatShortcut } from "./context-menu"
import { CoreUIProvider, type CoreUIProviderProps } from "./core-provider"
import { useViewportMatch, ViewportSync } from "./viewport"

const MOBILE_QUERY = "(max-width: 47.99em), ((pointer: coarse) and (max-height: 500px))"

/** UIProvider 的选项。 */
export interface UIProviderProps extends CoreUIProviderProps {
  /**
   * 原生应用质感配置：默认开启壳层禁选、平衡光标语义、防长按气泡、防幽灵拖拽、外部文件误拖防跳页与 Mod+S/Mod+P 拦截；
   * 传 false 关闭，或传对象按项开关。
   */
  appFeel?: boolean | AppFeelOptions
  /**
   * 全局上下文菜单配置：
   *   - 省略或 "registered"：仅接管已通过 useContextMenu / DataTable 注册的元素，其余区域保留浏览器原生菜单；
   *   - "global"：关闭浏览器默认右键菜单，全面接管并叠加内置编辑/选区/链接/图片原语；
   *   - 传入对象时可自定义 mode、primitives、fallback、onInspectImage 等选项。
   */
  contextMenu?: ContextMenuMode | ContextMenuOptions
  /** 通知（toast）的弹出位置，默认 "top-right"。 */
  notificationsPosition?: NotificationsProps["position"]
  /** 手机端（max-width: 47.99em）通知位置；省略且桌面端在底部时自动切为 "top-center"。 */
  mobileNotificationsPosition?: NotificationsProps["position"]
}

/**
 * 安装主题、通知、对话框、上下文菜单和图标：
 *
 *   import "@tenon/ui/styles.css"
 *   <UIProvider theme={createUiTheme({ preset: "compact" })} colorSchemeKey={app.storage.key("color-scheme")}>
 *     <AppRoot app={app} />
 *   </UIProvider>
 */
export function UIProvider({
  children,
  appFeel = true,
  contextMenu,
  notificationsPosition = "top-right",
  mobileNotificationsPosition,
  ...rest
}: UIProviderProps): ReactNode {
  const t = useText()
  const os = useOs()
  const isMobile = useViewportMatch(MOBILE_QUERY)
  const isMac = os === "macos" || os === "ios"
  const options: ContextMenuOptions = typeof contextMenu === "string" ? { mode: contextMenu } : (contextMenu ?? {})

  const resolvedPosition: NotificationsProps["position"] = isMobile
    ? (mobileNotificationsPosition ??
      (notificationsPosition.startsWith("bottom") ? "top-center" : notificationsPosition))
    : notificationsPosition

  const defaultPasteDenied = useCallback(() => {
    notifications.show({
      message: t("tenon.context_menu.paste_hint", { shortcut: formatShortcut("Mod+V", isMac) }),
      autoClose: 3000,
    })
  }, [isMac, t])

  return (
    <CoreUIProvider {...rest}>
      <AppFeelSync options={appFeel} />
      <ViewportSync />
      <Notifications position={resolvedPosition} limit={4} className="tn-notifications" />
      <ModalsProvider
        labels={{ confirm: t("tenon.common.confirm"), cancel: t("tenon.common.cancel") }}
        modalProps={{ zIndex: 260 }}
      >
        <ContextMenuProvider onPasteDenied={defaultPasteDenied} {...options}>
          {children}
        </ContextMenuProvider>
      </ModalsProvider>
    </CoreUIProvider>
  )
}

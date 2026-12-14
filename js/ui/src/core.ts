// @tenon/ui/core 是轻量前端入口：导出主题、国际化、应用骨架、基础组件与官网/文档/认证/错误页布局，
// 仅依赖 @mantine/core、@mantine/hooks、@tabler/icons-react、@tanstack/react-query、@tanstack/react-router，
// 配合 @tenon/ui/base.css 使用，适合官网、文档站、登录门户和嵌入式组件。

// ———————————————————————————— app ————————————————————————————
export * from "./app/app"
export * from "./app/document-title"
export * from "./app/keyboard"
export {
  Fill,
  type LayoutMode,
  type LayoutModeState,
  type LayoutState,
  type NavControl,
  NavControlProvider,
  type Navigation,
  Slot,
  type SlotName,
  useCollapseNav,
  useFullBleed,
  useHideMobileNav,
  useLayoutMode,
  useLayoutState,
  useMenuBadge,
  useNarrow,
  useNavCollapseRequested,
  useNavControl,
  useNavigation,
  useRouteHideMobileNav,
  useSlotFilled,
} from "./app/layout"
export { type Crumb, filterMenuItems, firstPage, type MenuItem } from "./app/menu"
export * from "./app/pwa"
export * from "./app/redirect"
export * from "./app/storage"
export * from "./app/tenant"
export * from "./app/version"
export * from "./app/version-notice"
// ———————————————————————————— blocks ————————————————————————————
export * from "./blocks/auth-layout"
export * from "./blocks/docs-layout"
export * from "./blocks/error-page"
export * from "./blocks/language-menu"
export * from "./blocks/site-layout"
export * from "./blocks/user-menu"
// ———————————————————————————— components ————————————————————————————
export * from "./components/action-menu"
export * from "./components/bottom-sheet"
export { CopyAction, type CopyActionProps } from "./components/copy-action"
export * from "./components/description-list"
export * from "./components/empty-state"
export * from "./components/error-message"
export * from "./components/image-lightbox"
export * from "./components/infinite-scroll"
export * from "./components/links"
export * from "./components/loading"
export * from "./components/menu-badge"
export * from "./components/overflow-tooltip"
export * from "./components/page"
export * from "./components/responsive-panel"
export * from "./components/search-input"
export * from "./components/stat-card"
export * from "./components/status-dot"
export * from "./components/table-card"
export * from "./components/truncated-text"
export * from "./components/upload-queue"
// ———————————————————————————— i18n ————————————————————————————
export * from "./i18n"
// ———————————————————————————— theme ————————————————————————————
export { type AppFeelOptions, appHtmlProps, isStandaloneDisplay, useStandalone } from "./theme/app-feel"
export { acquireBackDismiss, BACK_DISMISS_STATE_KEY, useBackDismiss } from "./theme/back-dismiss"
export * from "./theme/color-scheme"
export * from "./theme/context-menu"
export * from "./theme/core-provider"
export * from "./theme/file-size"
export * from "./theme/font-scale"
export * from "./theme/icons"
export * from "./theme/theme"
export * from "./theme/viewport"

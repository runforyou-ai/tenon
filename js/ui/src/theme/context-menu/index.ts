// 上下文菜单系统：纯数据菜单模型、DOM 冒泡采集注册与全局单实例渲染宿主。

export {
  CONTEXT_MENU_PRIORITY,
  type ContextMenuActionRowEntry,
  type ContextMenuActionRowItem,
  type ContextMenuCheckboxEntry,
  type ContextMenuContribution,
  type ContextMenuEditableSnapshot,
  type ContextMenuEntry,
  type ContextMenuItemEntry,
  type ContextMenuRadioGroupEntry,
  type ContextMenuRadioOption,
  type ContextMenuResolution,
  type ContextMenuResolver,
  type ContextMenuSection,
  type ContextMenuSnapshot,
  type ContextMenuSubmenuEntry,
  filterContextMenuEntries,
  formatShortcut,
  type NormalizedContextMenuEntry,
  type NormalizedContextMenuSection,
  normalizeContextMenu,
  resolveContextMenuContribution,
} from "./model"
export {
  buildPrimitiveSections,
  captureContextMenuSnapshot,
  copyToClipboard,
  type PrimitiveSectionOptions,
} from "./primitives"
export {
  type ContextMenuController,
  ContextMenuDropdownContent,
  type ContextMenuMode,
  type ContextMenuOptions,
  ContextMenuProvider,
  type ContextMenuProviderProps,
  useContextMenuController,
  useContextMenuScope,
} from "./provider"
export {
  buildAncestorPath,
  type CollectedContextMenu,
  collectContextMenuFromPath,
  hasLongPressContextMenu,
  hasRegisteredContextMenu,
  registerContextMenu,
  type UseContextMenuOptions,
  useContextMenu,
} from "./registry"
export { ContextMenuSheet, type ContextMenuSheetProps } from "./sheet"

// 触屏与手机端的动作表渲染器：将规范化上下文菜单或动作菜单渲染为底部抽屉，支持级联子菜单栈式钻取与实时搜索。

import {
  ActionIcon,
  Box,
  Checkbox,
  Divider,
  Drawer,
  Group,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core"
import { IconCheck, IconChevronLeft, IconChevronRight, IconSearch, IconX } from "@tabler/icons-react"
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react"
import { useText } from "../../i18n/i18n"
import { useBackDismiss } from "../back-dismiss"
import { filterContextMenuEntries, type NormalizedContextMenuEntry, type NormalizedContextMenuSection } from "./model"

type SubmenuFrame = Extract<NormalizedContextMenuEntry, { type: "submenu" }>

/** ContextMenuSheet 的属性。 */
export interface ContextMenuSheetProps {
  opened: boolean
  sections: readonly NormalizedContextMenuSection[]
  title?: ReactNode
  zIndex?: number
  onClose: () => void
}

/** 底部动作表：支持分组、横向快捷动作条、勾选、单选与栈式子菜单钻取。 */
export function ContextMenuSheet({ opened, sections, title, zIndex = 400, onClose }: ContextMenuSheetProps): ReactNode {
  const t = useText()
  const [stackIds, setStackIds] = useState<string[]>([])
  const [query, setQuery] = useState("")

  // 抽屉关闭时复位子菜单栈，防止父组件实时重渲染打断当前子菜单浏览。
  useEffect(() => {
    if (!opened) {
      setStackIds([])
      setQuery("")
    }
  }, [opened])

  const resolvedStack = useMemo(() => {
    const trail: SubmenuFrame[] = []
    let pool: readonly NormalizedContextMenuEntry[] = sections.flatMap((s) => s.entries)
    for (const id of stackIds) {
      const next = pool.find((entry): entry is SubmenuFrame => entry.type === "submenu" && entry.id === id)
      if (!next) break
      trail.push(next)
      pool = next.entries
    }
    return trail
  }, [sections, stackIds])

  const currentSub = resolvedStack.at(-1)
  const filteredSubEntries = useMemo(
    () => (currentSub ? filterContextMenuEntries(currentSub.entries, currentSub.searchable ? query : "") : []),
    [currentSub, query],
  )

  const pushSubmenu = (entry: SubmenuFrame) => {
    setQuery("")
    setStackIds([...resolvedStack.map((item) => item.id), entry.id])
  }

  const popSubmenu = () => {
    setQuery("")
    setStackIds(resolvedStack.slice(0, -1).map((item) => item.id))
  }

  // 移动端按返回键或左滑手势时，子菜单先退回上一级，根目录直接关闭动作表而不离开当前页。
  useBackDismiss(
    opened,
    () => {
      if (resolvedStack.length > 0) {
        popSubmenu()
      } else {
        onClose()
      }
    },
    resolvedStack.length,
  )

  const headerTitle = currentSub ? currentSub.label : title

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="bottom"
      size="auto"
      padding={0}
      withCloseButton={false}
      zIndex={zIndex}
      className="tn-sheet"
    >
      <div className="tn-sheet-surface" data-tn-context-menu-dropdown="true">
        <div className="tn-sheet-handle" aria-hidden />
        {(headerTitle || resolvedStack.length > 0) && (
          <Group className="tn-sheet-header" gap="xs" wrap="nowrap">
            {resolvedStack.length > 0 && (
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                aria-label={t("tenon.context_menu.back")}
                onClick={popSubmenu}
              >
                <IconChevronLeft size={18} stroke={1.8} />
              </ActionIcon>
            )}
            <Text fw={600} size="sm" truncate style={{ flex: 1 }}>
              {headerTitle}
            </Text>
            <ActionIcon variant="subtle" color="gray" size="lg" aria-label={t("tenon.common.close")} onClick={onClose}>
              <IconX size={18} stroke={1.6} />
            </ActionIcon>
          </Group>
        )}
        {currentSub?.searchable && (
          <Box px="md" pt="xs" pb={4}>
            <TextInput
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={currentSub.searchPlaceholder ?? t("tenon.context_menu.search")}
              leftSection={<IconSearch size={15} stroke={1.6} />}
            />
          </Box>
        )}
        <ScrollArea.Autosize mah="calc(var(--tn-vh, 100dvh) - var(--tn-safe-top) - 110px)" className="tn-sheet-body">
          <Stack gap={2} px="xs" pb="sm" pt={headerTitle || resolvedStack.length > 0 ? 4 : 0}>
            {currentSub ? (
              filteredSubEntries.length > 0 ? (
                renderSheetEntries(filteredSubEntries, onClose, pushSubmenu)
              ) : (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  {currentSub.emptyLabel ?? t("tenon.context_menu.empty")}
                </Text>
              )
            ) : (
              sections.map((section, idx) => (
                <Fragment key={section.id}>
                  {idx > 0 && <Divider my={4} />}
                  {section.label && (
                    <Text size="xs" fw={600} c="dimmed" px="sm" py={4}>
                      {section.label}
                    </Text>
                  )}
                  {renderSheetEntries(section.entries, onClose, pushSubmenu)}
                </Fragment>
              ))
            )}
          </Stack>
        </ScrollArea.Autosize>
      </div>
    </Drawer>
  )
}

function renderSheetEntries(
  entries: readonly NormalizedContextMenuEntry[],
  close: () => void,
  pushSubmenu: (entry: SubmenuFrame) => void,
): ReactNode {
  return entries.map((entry) => {
    switch (entry.type) {
      case "item":
        return (
          <UnstyledButton
            key={entry.id}
            type="button"
            className="tn-action-sheet-item"
            data-danger={entry.danger || undefined}
            disabled={entry.disabled}
            onClick={() => {
              if (entry.disabled) return
              entry.onSelect()
              if (entry.closeOnClick ?? true) close()
            }}
          >
            {entry.icon && <span className="tn-action-sheet-icon">{entry.icon}</span>}
            <span className="tn-action-sheet-label">{entry.label}</span>
          </UnstyledButton>
        )

      case "checkbox":
        return <SheetCheckboxItem key={entry.id} entry={entry} close={close} />

      case "radio-group":
        return <SheetRadioGroup key={entry.id} entry={entry} close={close} />

      case "action-row":
        return (
          <fieldset key={entry.id} className="tn-action-sheet-action-row" aria-label={entry.label}>
            {entry.items.map((item) => (
              <button
                key={item.id}
                type="button"
                className="tn-action-sheet-action-btn"
                data-active={item.active || undefined}
                disabled={item.disabled}
                aria-label={item.label}
                aria-pressed={item.active !== undefined ? item.active : undefined}
                onClick={() => {
                  if (item.disabled) return
                  item.onSelect()
                  if (item.closeOnClick ?? true) close()
                }}
              >
                {item.icon}
              </button>
            ))}
          </fieldset>
        )

      case "submenu":
        return (
          <UnstyledButton
            key={entry.id}
            type="button"
            className="tn-action-sheet-item"
            disabled={entry.disabled}
            onClick={() => {
              if (!entry.disabled) pushSubmenu(entry)
            }}
          >
            {entry.icon && <span className="tn-action-sheet-icon">{entry.icon}</span>}
            <span className="tn-action-sheet-label">{entry.label}</span>
            <IconChevronRight size={16} stroke={1.6} className="tn-action-sheet-chevron" />
          </UnstyledButton>
        )

      default:
        return null
    }
  })
}

function SheetCheckboxItem({
  entry,
  close,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "checkbox" }>
  close: () => void
}): ReactNode {
  const [checked, setChecked] = useState(entry.checked)
  useEffect(() => {
    setChecked(entry.checked)
  }, [entry.checked])

  return (
    <UnstyledButton
      type="button"
      className="tn-action-sheet-item"
      disabled={entry.disabled}
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => {
        if (entry.disabled) return
        const next = !checked
        setChecked(next)
        entry.onChange(next)
        if (entry.closeOnClick) close()
      }}
    >
      {entry.icon && <span className="tn-action-sheet-icon">{entry.icon}</span>}
      <span className="tn-action-sheet-label">{entry.label}</span>
      <Checkbox checked={checked} readOnly tabIndex={-1} aria-hidden style={{ pointerEvents: "none" }} />
    </UnstyledButton>
  )
}

function SheetRadioGroup({
  entry,
  close,
}: {
  entry: Extract<NormalizedContextMenuEntry, { type: "radio-group" }>
  close: () => void
}): ReactNode {
  const [value, setValue] = useState(entry.value)
  useEffect(() => {
    setValue(entry.value)
  }, [entry.value])

  return (
    <>
      {entry.label && (
        <Text size="xs" fw={600} c="dimmed" px="sm" py={4}>
          {entry.label}
        </Text>
      )}
      {entry.options.map((opt) => {
        const selected = value === opt.value
        return (
          <UnstyledButton
            key={opt.value}
            type="button"
            className="tn-action-sheet-item"
            data-active={selected || undefined}
            disabled={opt.disabled}
            role="menuitemradio"
            aria-checked={selected}
            onClick={() => {
              if (opt.disabled) return
              setValue(opt.value)
              entry.onChange(opt.value)
              if (entry.closeOnClick ?? true) close()
            }}
          >
            {opt.icon && <span className="tn-action-sheet-icon">{opt.icon}</span>}
            <span className="tn-action-sheet-label">{opt.label}</span>
            {selected && <IconCheck size={16} stroke={2} className="tn-action-sheet-check" />}
          </UnstyledButton>
        )
      })}
    </>
  )
}

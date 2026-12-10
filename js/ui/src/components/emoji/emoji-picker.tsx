import {
  ActionIcon,
  type ActionIconProps,
  Box,
  Drawer,
  Popover,
  type PopoverProps,
  ScrollArea,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from "@mantine/core"
import {
  IconClock,
  IconCoffee,
  IconConfetti,
  IconHandStop,
  IconHeart,
  IconMoodSmile,
  IconSearch,
  IconX,
} from "@tabler/icons-react"
import { type ComponentType, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useText } from "../../i18n/i18n"
import {
  DEFAULT_RECENT_EMOJIS,
  EMOJI_GROUP_ORDER,
  EMOJI_GROUPS,
  type EmojiCategoryId,
  type EmojiGroupId,
  filterEmojis,
  readRecentEmojis,
  recordRecentEmoji,
} from "./utils"

/** EmojiPickerLabels 是表情按钮与选择器面板所需的全部本地化文案。 */
export interface EmojiPickerLabels {
  /** 触发按钮的 Tooltip 与无障碍标签。 */
  trigger: string
  /** 顶部搜索框占位符。 */
  searchPlaceholder: string
  /** 搜索无匹配结果时的提示文案。 */
  empty: string
  /** 各分类标签与无障碍名称。 */
  categories: Record<EmojiCategoryId, string>
}

/** EmojiPickerLabelsOverride 允许按需覆盖表情选择器的部分本地化文案。 */
export interface EmojiPickerLabelsOverride extends Partial<Omit<EmojiPickerLabels, "categories">> {
  /** 按需覆盖部分分类名称。 */
  categories?: Partial<EmojiPickerLabels["categories"]>
}

/** EmojiPickerButtonProps 是表情选择器触发按钮与浮层面板的配置项。 */
export interface EmojiPickerButtonProps {
  /** 用户点选某个表情后的回调。 */
  onSelect: (emoji: string) => void
  /** 可选覆盖的本地化文案，默认从框架内置文案自动读取。 */
  labels?: EmojiPickerLabelsOverride
  /** 受控打开状态；不传则由组件内部维护。 */
  opened?: boolean
  /** 打开状态变更回调。 */
  onOpenedChange?: (opened: boolean) => void
  /** 面板即将打开前执行（常用于移动端在打开抽屉前先收起系统软键盘）。 */
  onBeforeOpen?: () => void
  /** 浮层展示形式：桌面端使用 Popover，移动端使用底部 Drawer。 */
  presentation?: "popover" | "sheet"
  /** Popover 弹出方位，默认 "top-start"。 */
  position?: PopoverProps["position"]
  /** Popover 面板宽度，默认 316。 */
  panelWidth?: number | string
  /** 表情列表滚动区域高度，默认 220。 */
  gridHeight?: number
  /** 本地保存最近使用表情的 localStorage key，默认 "tenon:recent-emojis"。 */
  storageKey?: string
  /** 禁用触发按钮。 */
  disabled?: boolean
  /** 关闭触发按钮上的悬停 Tooltip（触屏端建议开启）。 */
  disableTooltip?: boolean
  /** 触发按钮尺寸，默认 "input-sm"。 */
  buttonSize?: ActionIconProps["size"]
  /** 触发按钮圆角。 */
  buttonRadius?: ActionIconProps["radius"]
  /** 触发按钮附加样式类名。 */
  buttonClassName?: string
  /** 触发图标像素大小，默认 16。 */
  iconSize?: number
}

interface CategoryIconProps {
  size?: number
  stroke?: number
}

const CATEGORY_ICONS: Record<EmojiCategoryId, ComponentType<CategoryIconProps>> = {
  recent: IconClock,
  smileys: IconMoodSmile,
  gestures: IconHandStop,
  hearts: IconHeart,
  celebration: IconConfetti,
  objects: IconCoffee,
}

const ALL_CATEGORIES: readonly EmojiCategoryId[] = ["recent", ...EMOJI_GROUP_ORDER]

/**
 * EmojiPickerButton 渲染表情选择触发按钮及响应式的常用 Emoji 面板（桌面 Popover / 移动底部抽屉），
 * 支持中英文关键词检索、分类定位与最近使用记录持久化，点击表情后自动收起面板。
 */
export function EmojiPickerButton({
  onSelect,
  labels: labelOverrides,
  opened: controlledOpened,
  onOpenedChange,
  onBeforeOpen,
  presentation = "popover",
  position = "top-start",
  panelWidth = 316,
  gridHeight = 220,
  storageKey = "tenon:recent-emojis",
  disabled = false,
  disableTooltip = false,
  buttonSize = "input-sm",
  buttonRadius,
  buttonClassName,
  iconSize = 16,
}: EmojiPickerButtonProps): ReactNode {
  const t = useText()
  const labels = useMemo<EmojiPickerLabels>(
    () => ({
      trigger: labelOverrides?.trigger ?? t("tenon.emoji.button"),
      searchPlaceholder: labelOverrides?.searchPlaceholder ?? t("tenon.emoji.search_placeholder"),
      empty: labelOverrides?.empty ?? t("tenon.emoji.empty"),
      categories: {
        recent: labelOverrides?.categories?.recent ?? t("tenon.emoji.cat_recent"),
        smileys: labelOverrides?.categories?.smileys ?? t("tenon.emoji.cat_smileys"),
        gestures: labelOverrides?.categories?.gestures ?? t("tenon.emoji.cat_gestures"),
        hearts: labelOverrides?.categories?.hearts ?? t("tenon.emoji.cat_hearts"),
        celebration: labelOverrides?.categories?.celebration ?? t("tenon.emoji.cat_celebration"),
        objects: labelOverrides?.categories?.objects ?? t("tenon.emoji.cat_objects"),
      },
    }),
    [labelOverrides, t],
  )

  const [uncontrolledOpened, setUncontrolledOpened] = useState(false)
  const isControlled = controlledOpened !== undefined
  const opened = isControlled ? controlledOpened : uncontrolledOpened
  const [query, setQuery] = useState("")
  const [activeCategory, setActiveCategory] = useState<EmojiCategoryId>("recent")
  const [recentList, setRecentList] = useState<string[]>([])
  const groupRefs = useRef<Partial<Record<EmojiCategoryId, HTMLDivElement | null>>>({})

  const setOpened = useCallback(
    (next: boolean) => {
      if (next && disabled) return
      if (next) {
        onBeforeOpen?.()
        setRecentList(readRecentEmojis(storageKey))
      } else {
        setQuery("")
        setActiveCategory("recent")
      }
      if (!isControlled) setUncontrolledOpened(next)
      onOpenedChange?.(next)
    },
    [disabled, isControlled, onBeforeOpen, onOpenedChange, storageKey],
  )

  // 受控模式下由外部打开时，同步刷新最近使用记录，并在关闭时清理搜索态。
  useEffect(() => {
    if (opened) {
      setRecentList(readRecentEmojis(storageKey))
    } else {
      setQuery("")
      setActiveCategory("recent")
    }
  }, [opened, storageKey])

  const effectiveRecent = recentList.length > 0 ? recentList : DEFAULT_RECENT_EMOJIS
  const trimmedQuery = query.trim()
  const searchResults = useMemo(() => (trimmedQuery ? filterEmojis(trimmedQuery) : []), [trimmedQuery])

  const handlePick = useCallback(
    (emoji: string) => {
      const next = recordRecentEmoji(storageKey, emoji)
      setRecentList(next)
      onSelect(emoji)
      setOpened(false)
    },
    [onSelect, setOpened, storageKey],
  )

  const handleJumpCategory = useCallback((cat: EmojiCategoryId) => {
    setActiveCategory(cat)
    groupRefs.current[cat]?.scrollIntoView({ block: "start", behavior: "smooth" })
  }, [])

  const triggerButton = (
    <ActionIcon
      variant={opened ? "light" : "subtle"}
      color={opened ? "brand" : "gray"}
      size={buttonSize}
      radius={buttonRadius}
      className={buttonClassName}
      disabled={disabled}
      aria-label={labels.trigger}
      aria-expanded={opened}
      onMouseDown={(e) => {
        // 阻止点击按钮时抢走文本框焦点，保留当前光标选区。
        e.preventDefault()
      }}
      onClick={() => setOpened(!opened)}
    >
      <IconMoodSmile size={iconSize} />
    </ActionIcon>
  )

  const triggerNode =
    disableTooltip || opened ? (
      triggerButton
    ) : (
      <Tooltip label={labels.trigger} openDelay={350}>
        {triggerButton}
      </Tooltip>
    )

  const panelBody = (
    <Box
      className="tn-emoji-panel"
      onMouseDown={(e) => {
        // 允许点击搜索框正常聚焦输入，其余区域保持原消息输入框焦点。
        if (!(e.target instanceof HTMLInputElement)) {
          e.preventDefault()
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation()
          if (query) {
            setQuery("")
          } else {
            setOpened(false)
          }
        }
      }}
    >
      {presentation === "sheet" && <Box className="tn-emoji-sheet-handle" aria-hidden="true" />}

      <Box className="tn-emoji-search-wrap">
        <TextInput
          size="xs"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          placeholder={labels.searchPlaceholder}
          aria-label={labels.searchPlaceholder}
          leftSection={<IconSearch size={13} />}
          rightSection={
            query ? (
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label={t("tenon.common.clear_search")}
                onClick={() => setQuery("")}
              >
                <IconX size={12} />
              </ActionIcon>
            ) : undefined
          }
        />
      </Box>

      {!trimmedQuery && (
        <Box className="tn-emoji-tabs" role="tablist" aria-label={labels.trigger}>
          {ALL_CATEGORIES.map((cat) => {
            const Icon = CATEGORY_ICONS[cat]
            const active = activeCategory === cat
            return (
              <Tooltip key={cat} label={labels.categories[cat]} openDelay={400} disabled={presentation === "sheet"}>
                <UnstyledButton
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={labels.categories[cat]}
                  className="tn-emoji-tab"
                  data-active={active || undefined}
                  onClick={() => handleJumpCategory(cat)}
                >
                  <Icon size={15} stroke={1.7} />
                </UnstyledButton>
              </Tooltip>
            )
          })}
        </Box>
      )}

      <ScrollArea h={gridHeight} type="auto" scrollbarSize={6}>
        <Box
          className={
            presentation === "sheet" ? "tn-emoji-scroll-body tn-emoji-sheet-safe-bottom" : "tn-emoji-scroll-body"
          }
        >
          {trimmedQuery ? (
            searchResults.length === 0 ? (
              <Text size="xs" c="dimmed" className="tn-emoji-empty">
                {labels.empty}
              </Text>
            ) : (
              <Box className="tn-emoji-grid">
                {searchResults.map((item) => (
                  <UnstyledButton
                    key={item.e}
                    type="button"
                    className="tn-emoji-cell"
                    onClick={() => handlePick(item.e)}
                    aria-label={item.e}
                  >
                    {item.e}
                  </UnstyledButton>
                ))}
              </Box>
            )
          ) : (
            <>
              <Box
                ref={(el) => {
                  groupRefs.current.recent = el
                }}
              >
                <Box className="tn-emoji-group-title">{labels.categories.recent}</Box>
                <Box className="tn-emoji-grid">
                  {effectiveRecent.map((emoji) => (
                    <UnstyledButton
                      key={`recent:${emoji}`}
                      type="button"
                      className="tn-emoji-cell"
                      onClick={() => handlePick(emoji)}
                      aria-label={emoji}
                    >
                      {emoji}
                    </UnstyledButton>
                  ))}
                </Box>
              </Box>

              {EMOJI_GROUP_ORDER.map((groupId: EmojiGroupId) => (
                <Box
                  key={groupId}
                  mt={6}
                  ref={(el) => {
                    groupRefs.current[groupId] = el
                  }}
                >
                  <Box className="tn-emoji-group-title">{labels.categories[groupId]}</Box>
                  <Box className="tn-emoji-grid">
                    {EMOJI_GROUPS[groupId].map((item) => (
                      <UnstyledButton
                        key={`${groupId}:${item.e}`}
                        type="button"
                        className="tn-emoji-cell"
                        onClick={() => handlePick(item.e)}
                        aria-label={item.e}
                      >
                        {item.e}
                      </UnstyledButton>
                    ))}
                  </Box>
                </Box>
              ))}
            </>
          )}
        </Box>
      </ScrollArea>
    </Box>
  )

  if (presentation === "sheet") {
    return (
      <>
        {triggerNode}
        <Drawer
          opened={opened}
          onClose={() => setOpened(false)}
          position="bottom"
          withCloseButton={false}
          size="auto"
          padding={0}
          withinPortal
          trapFocus={false}
          styles={{
            content: {
              height: "auto",
              maxHeight: "calc(var(--tn-vh, 100dvh) - var(--tn-safe-top, env(safe-area-inset-top, 0px)) - 24px)",
              borderTopLeftRadius: "var(--mantine-radius-lg)",
              borderTopRightRadius: "var(--mantine-radius-lg)",
              overflow: "hidden",
            },
          }}
        >
          {panelBody}
        </Drawer>
      </>
    )
  }

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position={position}
      width={panelWidth}
      shadow="md"
      radius="md"
      withinPortal
      trapFocus={false}
      middlewares={{ flip: true, shift: { padding: 8 } }}
    >
      <Popover.Target>{triggerNode}</Popover.Target>
      <Popover.Dropdown p={0} role="dialog" aria-label={labels.trigger}>
        {panelBody}
      </Popover.Dropdown>
    </Popover>
  )
}

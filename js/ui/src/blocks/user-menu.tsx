// 用户账号面板：在桌面为头像触发的 Popover，在手机独立使用时为 BottomSheet，在 WorkspaceShell 手机「我的」视图中为内联分组卡片。

import {
  Avatar,
  Box,
  Center,
  Group,
  Indicator,
  type MantineColor,
  type MantineColorScheme,
  Popover,
  type PopoverProps,
  SegmentedControl,
  Stack,
  Text,
  UnstyledButton,
  useMantineColorScheme,
  VisuallyHidden,
} from "@mantine/core"
import {
  IconChevronRight,
  IconDeviceDesktop,
  IconLogout,
  IconMoon,
  IconPalette,
  IconSun,
  IconTextSize,
} from "@tabler/icons-react"
import { useNavigate } from "@tanstack/react-router"
import { createContext, type ReactNode, useContext, useState } from "react"
import { useApp } from "../app/app"
import { Slot, useNarrow, useSlotFilled } from "../app/layout"
import { confirmDiscard } from "../app/tabs-bridge"
import { BottomSheet } from "../components/bottom-sheet"
import { useText } from "../i18n/i18n"
import { type FontScale, useFontScale } from "../theme/font-scale"

/** 账号面板呈现形态：桌面弹出浮层、手机底部抽屉、手机端「我的」页内联卡片。 */
export type UserMenuMode = "popover" | "sheet" | "inline"

/** 账号面板上下文，供业务扩展区块（如工作区切换）感知所处形态并关闭外层容器。 */
export interface UserMenuContextValue {
  mode: UserMenuMode
  close: () => void
}

const UserMenuPresentationContext = createContext<UserMenuContextValue>({
  mode: "popover",
  close: () => {},
})

/** 读取当前账号面板的呈现模式与关闭方法。 */
export function useUserMenuContext(): UserMenuContextValue {
  return useContext(UserMenuPresentationContext)
}

/** 语义化的账号面板操作项描述。 */
export interface AccountActionItem {
  id?: string
  label: ReactNode
  description?: ReactNode
  icon?: ReactNode
  badge?: ReactNode
  danger?: boolean
  disabled?: boolean
  /** 应用内的跳转地址。 */
  to?: string
  onClick?: () => void
}

/** AccountActionButton 的选项。 */
export interface AccountActionButtonProps {
  label: ReactNode
  description?: ReactNode
  icon?: ReactNode
  rightSection?: ReactNode
  /** 是否在右侧展示跳转右箭头。 */
  chevron?: boolean
  danger?: boolean
  disabled?: boolean
  /** 点击后是否自动关闭外层 Popover/BottomSheet，默认 true。 */
  closeOnClick?: boolean
  onClick?: () => void
  className?: string
}

/** 介质无关的账号操作行按钮，适配桌面紧凑菜单与手机 48px 触控行。 */
export function AccountActionButton({
  label,
  description,
  icon,
  rightSection,
  chevron,
  danger,
  disabled,
  closeOnClick = true,
  onClick,
  className,
}: AccountActionButtonProps): ReactNode {
  const { close } = useUserMenuContext()
  return (
    <UnstyledButton
      type="button"
      className={className ? `tn-account-item ${className}` : "tn-account-item"}
      data-danger={danger || undefined}
      disabled={disabled}
      onClick={() => {
        if (disabled) return
        onClick?.()
        if (closeOnClick) close()
      }}
    >
      {icon && <span className="tn-account-item-icon">{icon}</span>}
      <Box className="tn-account-item-body">
        <Text size="sm" lh={1.3} truncate>
          {label}
        </Text>
        {description && (
          <Text size="xs" c="dimmed" lh={1.3} truncate>
            {description}
          </Text>
        )}
      </Box>
      {rightSection && <span className="tn-account-item-right">{rightSection}</span>}
      {chevron && <IconChevronRight size={16} stroke={1.6} className="tn-account-item-chevron" />}
    </UnstyledButton>
  )
}

/** UserMenu 的选项。 */
export interface UserMenuProps {
  /** 用户的名称：头像中显示首字，面板顶部显示全名。 */
  name?: string
  /** 用户的邮箱或账号，显示在名称下方。 */
  email?: string
  /** 头像的地址；没有时显示名称的首字。 */
  avatar?: string
  /** 调用应用的退出接口：撤销登录、清除会话 cookie，随后清除会话中的身份。 */
  logout?: () => Promise<unknown>
  /** 账号面板的快捷导航或操作项，例如“个人资料”。 */
  items?: AccountActionItem[]
  /** 额外业务区块（放在配色与插槽区），与 user-menu 插槽共用同一呈现模式。 */
  sections?: ReactNode
  /** 面板中的配色切换（亮色、暗色、跟随系统），默认显示；false 时不显示。 */
  colorScheme?: boolean
  /** 面板中的排版字号切换（标准、较大、大），默认在 UIProvider 启用 fontScaleKey 时显示；false 时不显示。 */
  fontScale?: boolean
  /** 桌面弹出方向，默认 bottom-end（顶栏右侧）；放在侧栏底部时用 right-end。 */
  position?: PopoverProps["position"]
  /** 头像右下角的状态点颜色（例如在线用 green、离开用 gray）；不设置时不显示。 */
  statusColor?: MantineColor
  /** 显式指定呈现模式；传 "inline" 时直接渲染卡片主体，无头像触发按钮。 */
  mode?: UserMenuMode
  /** 手机端独立使用时是否自动升级为 BottomSheet，默认 true。 */
  mobileSheet?: boolean
  /** 手机断点媒体查询，默认 "(max-width: 47.99em)"。 */
  mobileQuery?: string | false
  /** 供 WorkspaceShell 手机「我的」视图插入的导航区块。 */
  navSection?: ReactNode
  /** inline 模式下触发子项关闭动作时的回调（例如收起手机「我的/更多」全屏视图）。 */
  onClose?: () => void
}

/** 用户菜单：根据桌面、手机或内联场景自动以 Popover、BottomSheet 或原生分组卡片呈现。 */
export function UserMenu({
  name,
  email,
  avatar,
  logout,
  items = [],
  sections,
  colorScheme = true,
  fontScale = true,
  position = "bottom-end",
  statusColor,
  mode,
  mobileSheet = true,
  mobileQuery = "(max-width: 47.99em)",
  navSection,
  onClose,
}: UserMenuProps): ReactNode {
  const app = useApp()
  const t = useText()
  const navigate = useNavigate()
  const isMobile = useNarrow(mobileQuery)
  const [opened, setOpened] = useState(false)
  const hasSlot = useSlotFilled("user-menu")
  const { enabled: fontScaleEnabled } = useFontScale()
  const showFontScale = fontScale && fontScaleEnabled

  const resolvedMode: UserMenuMode = mode ?? (mobileSheet && isMobile ? "sheet" : "popover")
  const close = () => setOpened(false)

  const signOut = async () => {
    close()
    // 标签中有未保存的修改时先询问，用户选择留下时不退出。
    if (!(await confirmDiscard(app))) return
    try {
      await logout?.()
    } finally {
      app.session.signOut()
    }
  }

  const avatarTrigger = (
    <UnstyledButton
      type="button"
      className="tn-avatar"
      aria-label={t("tenon.user_menu.label")}
      onClick={() => setOpened((prev) => !prev)}
    >
      <Indicator
        inline
        color={statusColor}
        size={9}
        offset={3}
        position="bottom-end"
        withBorder
        disabled={!statusColor}
      >
        <Avatar src={avatar} size={32} radius="xl" color="brand">
          {name?.slice(0, 1)}
        </Avatar>
      </Indicator>
    </UnstyledButton>
  )

  const profileHeader = (size: number) =>
    (name || email) && (
      <Group
        gap="sm"
        wrap="nowrap"
        className={resolvedMode === "inline" ? "tn-account-card tn-account-profile" : "tn-menu-section tn-menu-user"}
      >
        <Indicator
          inline
          color={statusColor}
          size={resolvedMode === "inline" ? 11 : 9}
          offset={3}
          position="bottom-end"
          withBorder
          disabled={!statusColor}
        >
          <Avatar src={avatar} size={size} radius="xl" color="brand">
            {name?.slice(0, 1)}
          </Avatar>
        </Indicator>
        <Box style={{ minWidth: 0, flex: 1 }}>
          {name && (
            <Text size={resolvedMode === "inline" ? "md" : "sm"} fw={600} truncate>
              {name}
            </Text>
          )}
          {email && (
            <Text size="xs" c="dimmed" truncate>
              {email}
            </Text>
          )}
        </Box>
      </Group>
    )

  const renderActionItems = () =>
    items.map((item, idx) => (
      <AccountActionButton
        key={item.id ?? idx}
        icon={item.icon}
        label={item.label}
        description={item.description}
        rightSection={item.badge}
        chevron={resolvedMode !== "popover" && Boolean(item.to)}
        danger={item.danger}
        disabled={item.disabled}
        onClick={() => (item.to ? void navigate({ to: item.to }) : item.onClick?.())}
      />
    ))

  if (resolvedMode === "inline") {
    return (
      <UserMenuPresentationContext.Provider value={{ mode: "inline", close: () => onClose?.() }}>
        <Stack gap="sm" className="tn-account-inline">
          {profileHeader(44)}
          {navSection}
          {(Boolean(sections) || hasSlot) && (
            <div className="tn-account-card">
              {sections}
              <Slot name="user-menu" />
            </div>
          )}
          {(items.length > 0 || colorScheme || showFontScale) && (
            <div className="tn-account-card">
              {renderActionItems()}
              {colorScheme && <ColorSchemePicker />}
              {showFontScale && <FontScalePicker />}
            </div>
          )}
          <div className="tn-account-card">
            <AccountActionButton
              icon={<IconLogout size={18} stroke={1.6} />}
              label={t("tenon.user_menu.sign_out")}
              danger
              closeOnClick={false}
              onClick={() => void signOut()}
            />
          </div>
        </Stack>
      </UserMenuPresentationContext.Provider>
    )
  }

  const panelBody = (
    <UserMenuPresentationContext.Provider value={{ mode: resolvedMode, close }}>
      {resolvedMode === "popover" && profileHeader(32)}
      {items.length > 0 && <div className="tn-menu-section">{renderActionItems()}</div>}
      {colorScheme && <ColorSchemePicker />}
      {showFontScale && <FontScalePicker />}
      {sections}
      <Slot name="user-menu" />
      <div className="tn-menu-section">
        <AccountActionButton
          icon={<IconLogout size={18} stroke={1.5} />}
          label={t("tenon.user_menu.sign_out")}
          danger
          closeOnClick={false}
          onClick={() => void signOut()}
        />
      </div>
    </UserMenuPresentationContext.Provider>
  )

  if (resolvedMode === "sheet") {
    return (
      <>
        {avatarTrigger}
        <BottomSheet
          opened={opened}
          onClose={close}
          title={
            <Group gap="xs" wrap="nowrap">
              <Avatar src={avatar} size={24} radius="xl" color="brand">
                {name?.slice(0, 1)}
              </Avatar>
              <Box style={{ minWidth: 0 }}>
                <Text size="sm" fw={600} truncate>
                  {name || t("tenon.user_menu.label")}
                </Text>
              </Box>
            </Group>
          }
        >
          <Box pb="xs">{panelBody}</Box>
        </BottomSheet>
      </>
    )
  }

  return (
    <Popover opened={opened} onChange={setOpened} width={264} position={position} shadow="md" radius="md" withinPortal>
      <Popover.Target>{avatarTrigger}</Popover.Target>
      <Popover.Dropdown p={0} className="tn-account-popover">
        {panelBody}
      </Popover.Dropdown>
    </Popover>
  )
}

// 三种配色：取值、显示文字的消息 ID 和图标。
const schemes = [
  { value: "light", label: "tenon.user_menu.light", icon: IconSun },
  { value: "dark", label: "tenon.user_menu.dark", icon: IconMoon },
  { value: "auto", label: "tenon.user_menu.auto", icon: IconDeviceDesktop },
] as const

/** 配色：一行“主题”，右边是亮色、暗色、跟随系统的三段切换（SegmentedControl）。 */
function ColorSchemePicker(): ReactNode {
  const { colorScheme, setColorScheme } = useMantineColorScheme()
  const t = useText()
  return (
    <Group className="tn-schemes" justify="space-between" gap="sm" wrap="nowrap">
      <Group gap="xs" wrap="nowrap">
        <IconPalette size={18} stroke={1.5} />
        <Text size="sm">{t("tenon.user_menu.theme")}</Text>
      </Group>
      <SegmentedControl
        size="xs"
        radius="xl"
        aria-label={t("tenon.user_menu.color_scheme")}
        value={colorScheme}
        onChange={(v) => setColorScheme(v as MantineColorScheme)}
        data={schemes.map(({ value, label, icon: SchemeIcon }) => ({
          value,
          label: (
            <Center>
              <SchemeIcon size={14} stroke={1.8} />
              <VisuallyHidden>{t(label)}</VisuallyHidden>
            </Center>
          ),
        }))}
      />
    </Group>
  )
}

// 三种排版字号档位：取值与显示文字的消息 ID。
const fontScaleOptions = [
  { value: "default", label: "tenon.user_menu.font_size_default" },
  { value: "large", label: "tenon.user_menu.font_size_large" },
  { value: "xlarge", label: "tenon.user_menu.font_size_xlarge" },
] as const

/** 排版字号：一行“字号”，右边是标准、较大、大的三段切换（SegmentedControl）。 */
function FontScalePicker(): ReactNode {
  const { fontScale, setFontScale } = useFontScale()
  const t = useText()
  return (
    <Group className="tn-schemes" justify="space-between" gap="sm" wrap="nowrap">
      <Group gap="xs" wrap="nowrap">
        <IconTextSize size={18} stroke={1.5} />
        <Text size="sm">{t("tenon.user_menu.font_size")}</Text>
      </Group>
      <SegmentedControl
        size="xs"
        radius="xl"
        aria-label={t("tenon.user_menu.font_size")}
        value={fontScale}
        onChange={(v) => setFontScale(v as FontScale)}
        data={fontScaleOptions.map(({ value, label }) => ({
          value,
          label: t(label),
        }))}
      />
    </Group>
  )
}

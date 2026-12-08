// 主题：三套样式预设和由设计令牌生成主题。外观只通过 Mantine 的主题表达，组件不写死颜色和尺寸。

import { generateColors } from "@mantine/colors-generator"
import {
  ActionIcon,
  type ActionIconCssVariables,
  Button,
  type CSSVariablesResolver,
  createTheme,
  Input,
  type MantineColorsTuple,
  type MantineThemeOverride,
  mergeThemeOverrides,
} from "@mantine/core"

// ———————————————————————————— 色板 ————————————————————————————

/**
 * 预设的主题色：26 种命名颜色，名称是英文名的小写连字符写法，例如 Sky blue 写作 sky-blue。
 * 其中 5 个核心语义状态色（green、yellow、deep-orange、bright-blue、red）采用低眩光精调色板，兼顾亮暗模式对比度与长时阅读舒适度。
 */
export const primaryColors = {
  "blue-gray": "#63687c",
  brown: "#5d4037",
  tomato: "#f06418",
  "deep-orange": "#be5512",
  "bright-orange": "#ffa903",
  yellow: "#9d6a0a",
  "bright-green": "#6bd731",
  green: "#248654",
  "light-blue": "#00b5ff",
  "sky-blue": "#099cff",
  "pale-blue": "#5474b4",
  "bright-blue": "#2560c8",
  "deep-blue": "#1f32c4",
  "pale-indigo": "#4c5897",
  purple: "#4f23c0",
  "pale-purple": "#504c97",
  violet: "#7b2eda",
  "pale-violet": "#6b31b2",
  "dark-pink": "#8931b2",
  "bright-pink": "#c02adf",
  pink: "#f018e8",
  magenta: "#f01879",
  "bright-red": "#f0185c",
  "pale-red": "#c91a52",
  "deep-red": "#c91a25",
  red: "#be3137",
} as const

/** 预设主题色的名称。 */
export type PrimaryColor = keyof typeof primaryColors

type SemanticStatusColor = "green" | "yellow" | "deep-orange" | "bright-blue" | "red"

// 核心状态色采用克制饱和度的 10 级精调色板，[6] 满足白字 AA 对比度，[7] 满足浅底与主表面可读性。
const semanticPalettes: Record<SemanticStatusColor, MantineColorsTuple> = {
  green: ["#eef8f2", "#d8f0e2", "#b3e0c6", "#86cca5", "#5bb685", "#379e69", "#248654", "#1d7046", "#175b39", "#11472c"],
  yellow: [
    "#fbf6e6",
    "#f5e9c6",
    "#ebd494",
    "#dfb95f",
    "#d29f33",
    "#b98216",
    "#9d6a0a",
    "#825608",
    "#694507",
    "#523605",
  ],
  "deep-orange": [
    "#fdf2e9",
    "#fae1cc",
    "#f4c49c",
    "#eba268",
    "#e1823c",
    "#d4681c",
    "#be5512",
    "#9f440d",
    "#82360a",
    "#672a08",
  ],
  "bright-blue": [
    "#edf4fd",
    "#d8e7fa",
    "#b3cef5",
    "#86b0ee",
    "#5a91e5",
    "#3a76da",
    "#2560c8",
    "#1d4ea8",
    "#17408b",
    "#11326e",
  ],
  red: ["#fdf0f0", "#f9dada", "#f2b7b8", "#e88d90", "#dc6468", "#cf464b", "#be3137", "#a1262c", "#851e24", "#6b171c"],
}

/** 26 种预设的色板，都放进主题的 colors，组件用名称取色，例如 color="deep-orange"。 */
const presetColors = Object.fromEntries(
  Object.entries(primaryColors).map(([name, hex]) => [
    name,
    Object.hasOwn(semanticPalettes, name) ? semanticPalettes[name as SemanticStatusColor] : generateColors(hex),
  ]),
) as Record<PrimaryColor, MantineColorsTuple>

/**
 * 由主题色生成 Mantine 的 10 级色板，用 Mantine 官方的颜色生成器（@mantine/colors-generator），
 * 结果与 mantine.dev/colors-generator 一致。color 是预设的名称（见 primaryColors）或者颜色值，例如 #0f766e。
 */
export function palette(color: PrimaryColor | (string & {})): MantineColorsTuple {
  if (Object.hasOwn(presetColors, color)) return presetColors[color as PrimaryColor]
  try {
    return generateColors(color)
  } catch {
    throw new Error(
      `@tenon/ui: invalid color ${JSON.stringify(color)}, expected #rrggbb or one of ${Object.keys(primaryColors).join(", ")}`,
    )
  }
}

/**
 * 样式预设的名称，按空间密度区分：
 *   - compact：紧凑，控件更低、圆角和间距更紧，一屏能看到更多数据；
 *   - comfortable：舒展，柔和圆角与常规控件高度，适合控制台与多栏工作台；
 *   - spacious：宽松，大标题、宽行距，适合官网、文章和文档。
 * 预设只管空间密度与节奏，compact 与 comfortable 共用清晰的字号标尺，与布局无关。
 */
export type Preset = "compact" | "comfortable" | "spacious"

/** 亮色模式表面明度风格：crisp 为通透纯白主面，soft 为低眩光柔光阶梯（适合长时盯屏的工作台与后台）。 */
export type SurfaceStyle = "crisp" | "soft"

/** 中性灰阶色温：slate 为略冷中性灰，warm 为微暖纸感石色（减少短波蓝光刺激）。 */
export type NeutralTone = "slate" | "warm"

/** 组件按密度与表面风格排版用到的值，放在主题的 other.tenon 中。 */
export interface LayoutMetrics {
  preset: Preset
  /** 内容区和卡片的内边距（Mantine 的间距名）。 */
  contentPadding: "sm" | "md" | "lg" | "xl"
  /** 表单控件、按钮的默认尺寸。 */
  controlSize: "xs" | "sm" | "md"
  /** 亮色表面风格，默认 crisp。 */
  surface?: SurfaceStyle
  /** 中性灰阶色温，默认 slate。 */
  neutral?: NeutralTone
  /** 日期时间的显示格式（dayjs 的写法），由应用用 createUiTheme 的 datetimeFormat 设置；没有设置时是 YYYY-MM-DD HH:mm。 */
  datetimeFormat?: string
}

// cjkPunctuation 是字体栈的前缀：中文页面（<html lang="zh-...">）中是 styles.css 定义的 "Tenon CJK Punctuation"，
// 它只包含中英文共用码位的引号、省略号、破折号和间隔号，交给中文字体显示为全角；其他语言的页面中为空。
// 自定义属性在 :root 上计算，所以按 <html> 的 lang 生效。
const cjkPunctuation = "var(--tn-cjk-punctuation,)"

// 系统字体，不额外加载字体。西文字体在前：字母、数字和 •、- 这类西文符号用西文字体；汉字回落到后面的
// 中文字体（苹方、思源黑体、微软雅黑）。Linux 上常见的西文字体是 Noto Sans 和 Liberation Sans。
const systemFonts =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", "Liberation Sans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
const fontFamily = `${cjkPunctuation} ${systemFonts}`
// 等宽字体：代码中的中文（注释、输出）回落到中文字体显示。
const fontFamilyMonospace =
  'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, "Liberation Mono", "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", monospace'

// 中性色：比 Mantine 默认的灰略冷一点，线条和背景更干净。
const slate: MantineColorsTuple = [
  "#f8f9fb",
  "#f1f3f6",
  "#e5e8ee",
  "#d4d9e1",
  "#aab2bf",
  "#8892a2",
  "#5f6878",
  "#4a5262",
  "#343a46",
  "#1f232b",
]

// 微暖纸感石色：极低暖调色度，减少长时办公阅读的蓝光刺激；索引语义与 slate 一致。
const warm: MantineColorsTuple = [
  "#f7f6f2",
  "#efeee9",
  "#e5e4dd",
  "#d5d3ca",
  "#b5b2a8",
  "#8c897f",
  "#646159",
  "#4d4a44",
  "#383631",
  "#2c2b28",
]

// 暗色：Mantine 的 dark 色板从浅到深，[7] 是页面背景、[6] 是面板、[4] 是边框。偏中性略冷。
const dark: MantineColorsTuple = [
  "#d6d9df",
  "#b4b9c3",
  "#8b919e",
  "#6e7585",
  "#383c46",
  "#2c3039",
  "#23262e",
  "#1a1d23",
  "#14161b",
  "#0e0f13",
]

// 微暖暗色：与 warm 中性色温呼应的深炭灰，[9] 是外壳、[8] 是画布、[7] 是面板、[6] 是抬升面。
const warmDark: MantineColorsTuple = [
  "#d9d7d1",
  "#b6b3ab",
  "#8f8c84",
  "#76726a",
  "#3e3c37",
  "#31302c",
  "#272623",
  "#1f1e1b",
  "#181715",
  "#12110f",
]

function metrics(m: LayoutMetrics): MantineThemeOverride {
  return { other: { tenon: m } }
}

/** 生成响应 --tn-font-scale 与浏览器根字号的 rem 字号表达式。 */
function scaledFontSize(px: number): string {
  return `calc(${px / 16}rem * var(--tn-font-scale, 1))`
}

/** 生成随 --tn-font-scale 温和增长的控件高度表达式，仅补偿文字增高而不膨胀外围间距。 */
function scaledControlHeight(px: number): string {
  return `calc(${px}px + (var(--tn-font-scale, 1) - 1) * 16px)`
}

function actionIconComponent(trackControlHeight: boolean) {
  return ActionIcon.extend({
    defaultProps: { variant: "subtle" },
    vars: (theme, props) => {
      const root: Partial<Record<ActionIconCssVariables["root"], string>> = {}
      if (props.color === undefined && (props.variant === undefined || props.variant === "subtle")) {
        const colors = theme.variantColorResolver({
          color: "gray",
          theme,
          variant: "subtle",
          autoContrast: props.autoContrast,
        })
        root["--ai-bg"] = colors.background
        root["--ai-hover"] = colors.hover
        root["--ai-hover-color"] = colors.hoverColor
        root["--ai-color"] = colors.color
        root["--ai-bd"] = colors.border
      }
      if (trackControlHeight && props.size === "input-sm") {
        root["--ai-size"] = "var(--tn-control-height, 36px)"
      }
      return { root }
    },
  })
}

const semanticStatusColors: readonly SemanticStatusColor[] = ["green", "yellow", "deep-orange", "bright-blue", "red"]

const brightTextColors: readonly PrimaryColor[] = ["bright-orange", "bright-green", "light-blue", "sky-blue"]

const controlHeights: Record<Preset, string> = {
  compact: scaledControlHeight(34),
  comfortable: scaledControlHeight(36),
  spacious: scaledControlHeight(42),
}

/** uiCssVariablesResolver 注入当前预设的控件基准高度、亮暗语义色对比度与 soft 表面阶梯变量。 */
export const uiCssVariablesResolver: CSSVariablesResolver = (theme) => {
  const m = layoutMetrics(theme)
  const light: Record<string, string> = {
    "--mantine-color-yellow-light": "color-mix(in srgb, var(--mantine-color-yellow-4) 22%, transparent)",
    "--mantine-color-yellow-light-hover": "color-mix(in srgb, var(--mantine-color-yellow-4) 30%, transparent)",
  }
  const darkVars: Record<string, string> = {
    "--mantine-color-default-border": "var(--tn-border-strong)",
    "--mantine-color-default-hover": "color-mix(in srgb, var(--tn-text) 8%, var(--tn-surface-elevated))",
    "--mantine-color-brand-light": "color-mix(in srgb, var(--mantine-color-brand-5) 16%, transparent)",
    "--mantine-color-brand-light-hover": "color-mix(in srgb, var(--mantine-color-brand-5) 24%, transparent)",
    "--mantine-color-brand-light-color": "var(--mantine-color-brand-3)",
    "--mantine-color-brand-text": "var(--mantine-color-brand-3)",
    "--mantine-color-red-text": "var(--mantine-color-red-3)",
  }
  for (const name of semanticStatusColors) {
    light[`--mantine-color-${name}-text`] = `var(--mantine-color-${name}-7)`
    light[`--mantine-color-${name}-light-color`] = `var(--mantine-color-${name}-7)`
    darkVars[`--mantine-color-${name}-light`] = `color-mix(in srgb, var(--mantine-color-${name}-5) 16%, transparent)`
    darkVars[`--mantine-color-${name}-light-hover`] =
      `color-mix(in srgb, var(--mantine-color-${name}-5) 24%, transparent)`
    darkVars[`--mantine-color-${name}-light-color`] = `var(--mantine-color-${name}-3)`
  }
  for (const name of brightTextColors) {
    light[`--mantine-color-${name}-text`] = `var(--mantine-color-${name}-9)`
    light[`--mantine-color-${name}-light-color`] = `var(--mantine-color-${name}-9)`
  }
  if (m.surface === "soft") {
    light["--tn-shell"] = "var(--mantine-color-gray-2)"
    light["--tn-canvas"] = "var(--mantine-color-gray-1)"
    light["--tn-navbar"] = "var(--mantine-color-gray-1)"
    light["--tn-secondary"] = "color-mix(in srgb, var(--tn-navbar) 76%, var(--tn-surface))"
    light["--tn-surface"] = "var(--mantine-color-gray-0)"
    light["--tn-surface-elevated"] = m.neutral === "warm" ? "#fdfcf9" : "#fcfcfd"
    light["--tn-input-filled-bg"] = "var(--tn-surface-elevated)"
    light["--tn-input-filled-bd"] = "var(--tn-border-strong)"
    light["--tn-ws-hover"] = "color-mix(in srgb, var(--tn-text) 7%, transparent)"
    light["--tn-active-bg"] = "color-mix(in srgb, var(--mantine-color-brand-5) 9%, var(--tn-surface))"
    light["--tn-header-blur"] = "color-mix(in srgb, var(--tn-surface) 84%, transparent)"
    light["--mantine-color-body"] = "var(--tn-surface)"
    light["--mantine-color-default"] = "var(--tn-surface-elevated)"
    light["--mantine-color-default-hover"] = "var(--tn-hover)"
    light["--mantine-color-default-border"] = "var(--tn-border-strong)"
    light["--mantine-color-text"] = "var(--tn-text)"
  }
  return {
    variables: {
      "--tn-control-height": controlHeights[m.preset],
    },
    light,
    dark: darkVars,
  }
}

/** 三套预设共用的部分：字体、色板、焦点、组件的默认属性。 */
function base(m: LayoutMetrics): MantineThemeOverride {
  const size = m.controlSize
  return createTheme({
    fontFamily,
    fontFamilyMonospace,
    primaryColor: "brand",
    primaryShade: { light: 6, dark: 5 },
    colors: { ...presetColors, brand: presetColors["blue-gray"], gray: slate, dark },
    cursorType: "pointer",
    activeClassName: "tn-active",
    focusRing: "auto",
    autoContrast: true,
    defaultGradient: { from: "brand.5", to: "brand.7", deg: 135 },
    headings: { fontFamily, fontWeight: "600" },
    components: {
      Button:
        size === "sm"
          ? Button.extend({
              defaultProps: { size },
              vars: (_, props) =>
                props.size === undefined || props.size === "sm"
                  ? {
                      root: {
                        "--button-height": "var(--tn-control-height, 36px)",
                        "--button-padding-x":
                          m.preset === "compact"
                            ? "var(--tn-button-padding-x, 12px)"
                            : "var(--tn-button-padding-x, 14px)",
                        "--button-fz": "var(--mantine-font-size-sm)",
                      },
                    }
                  : { root: {} },
            })
          : { defaultProps: { size } },
      ActionIcon: actionIconComponent(size === "sm"),
      Input:
        size === "sm"
          ? Input.extend({
              vars: (_, props) =>
                props.size === undefined || props.size === "sm"
                  ? {
                      wrapper: {
                        "--input-height": "var(--tn-control-height, 36px)",
                        "--input-fz": "var(--mantine-font-size-sm)",
                      },
                    }
                  : { wrapper: {} },
            })
          : {},
      InputWrapper: { defaultProps: { inputWrapperOrder: ["label", "input", "description", "error"] } },
      TextInput: { defaultProps: { size } },
      PasswordInput: { defaultProps: { size } },
      NumberInput: { defaultProps: { size } },
      Textarea: { defaultProps: { size } },
      Select: { defaultProps: { size } },
      MultiSelect: { defaultProps: { size } },
      TagsInput: { defaultProps: { size } },
      ColorInput: { defaultProps: { size } },
      Autocomplete: { defaultProps: { size } },
      DateInput: { defaultProps: { size } },
      Checkbox: { defaultProps: { size: size === "md" ? "sm" : "xs" } },
      Switch: { defaultProps: { size: size === "md" ? "sm" : "xs" } },
      Radio: { defaultProps: { size: size === "md" ? "sm" : "xs" } },
      SegmentedControl: {
        defaultProps: {
          size,
          radius: "md",
          withItemsBorders: false,
          transitionDuration: 180,
          transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        },
      },
      Card: { defaultProps: { withBorder: true, shadow: "none", padding: m.contentPadding } },
      Paper: { defaultProps: { withBorder: true, shadow: "none" } },
      Menu: { defaultProps: { shadow: "md", position: "bottom-end", offset: 6, transitionProps: { duration: 120 } } },
      // 弹出层以视口 fixed 定位并留出 8px 边距，覆盖 Menu 与 Combobox 内部浮层。
      Popover: {
        defaultProps: {
          shadow: "md",
          offset: 8,
          floatingStrategy: "fixed",
          middlewares: { flip: true, shift: { padding: 8 } },
          transitionProps: { duration: 120 },
        },
      },
      // 下拉选择框左对齐输入框边缘，与默认 width="target" 一致。
      Combobox: { defaultProps: { position: "bottom-start" } },
      Tooltip: {
        defaultProps: { openDelay: 300, withArrow: false, color: "dark", fz: "xs", floatingStrategy: "fixed" },
      },
      // 状态点层级仅高于自身包裹的元素，位于抽屉与模态框之下。
      Indicator: { defaultProps: { zIndex: 1 } },
      Badge: { defaultProps: { variant: "light", radius: "sm", tt: "none", fw: 500 } },
      Modal: {
        defaultProps: {
          centered: true,
          zIndex: 250,
          overlayProps: { backgroundOpacity: 0.4, blur: 2 },
          removeScrollProps: { noIsolation: true, allowPinchZoom: true },
        },
        styles: { title: { fontWeight: 600 } },
      },
      Drawer: {
        defaultProps: {
          overlayProps: { backgroundOpacity: 0.4, blur: 2 },
          removeScrollProps: { noIsolation: true, allowPinchZoom: true },
        },
        styles: { title: { fontWeight: 600 } },
      },
      Notification: { defaultProps: { withBorder: true } },
    },
    ...metrics(m),
  })
}

// compact 预设的暗色：带一点主色调的深灰。[7] 是页面背景、[8] 是侧栏、[6] 是悬停、[4] 是边框。
const compactDark: MantineColorsTuple = [
  "#d5d9e0",
  "#b0b7c3",
  "#8a93a3",
  "#6e7788",
  "#3d4452",
  "#2c323d",
  "#232831",
  "#1b1f26",
  "#15181e",
  "#0f1115",
]

// 工作台与后台共用的字号与行高标尺：密度与可读性正交，以 14.5px 为界面主字、16px 为阅读正文、13px 为全站下限，
// 全部随 --tn-font-scale 与浏览器根字号缩放。
const uiFontSizes = {
  xs: scaledFontSize(13),
  sm: scaledFontSize(14.5),
  md: scaledFontSize(16),
  lg: scaledFontSize(18),
  xl: scaledFontSize(21),
}
const uiLineHeights = { xs: "1.4", sm: "1.45", md: "1.55", lg: "1.6", xl: "1.65" }
const uiHeadings = {
  sizes: {
    h1: { fontSize: scaledFontSize(26), lineHeight: "1.3" },
    h2: { fontSize: scaledFontSize(21), lineHeight: "1.35" },
    h3: { fontSize: scaledFontSize(18), lineHeight: "1.4" },
    h4: { fontSize: scaledFontSize(16), lineHeight: "1.45" },
  },
}

/** compact 预设：紧凑空间密度，适合表格和表单多的后台。正文 16px、界面主字 14.5px、控件基准 34px 高。 */
const compact: MantineThemeOverride = mergeThemeOverrides(
  base({ preset: "compact", contentPadding: "md", controlSize: "sm" }),
  createTheme({
    colors: { dark: compactDark },
    defaultRadius: "sm",
    radius: { xs: "2px", sm: "4px", md: "8px", lg: "12px", xl: "16px" },
    fontSizes: uiFontSizes,
    lineHeights: uiLineHeights,
    spacing: { xs: "8px", sm: "10px", md: "14px", lg: "18px", xl: "24px" },
    headings: uiHeadings,
  }),
)

/** comfortable 预设：舒展留白与柔和圆角，适合控制台与多栏工作台。正文 16px、界面主字 14.5px、控件基准 36px 高。 */
const comfortable: MantineThemeOverride = mergeThemeOverrides(
  base({ preset: "comfortable", contentPadding: "lg", controlSize: "sm" }),
  createTheme({
    defaultRadius: "md",
    radius: { xs: "4px", sm: "6px", md: "8px", lg: "12px", xl: "16px" },
    fontSizes: uiFontSizes,
    lineHeights: uiLineHeights,
    headings: uiHeadings,
  }),
)

// spacious 预设的字体：拉丁字母优先用 Inter（项目引入 @fontsource-variable/inter 时），中文仍是系统字体。
const spaciousFontFamily = `${cjkPunctuation} "Inter Variable", Inter, ${systemFonts}`

/** spacious 预设：大标题、宽松的行距，适合官网、文章和文档。 */
const spacious: MantineThemeOverride = mergeThemeOverrides(
  base({ preset: "spacious", contentPadding: "xl", controlSize: "md" }),
  createTheme({
    fontFamily: spaciousFontFamily,
    defaultRadius: "md",
    radius: { xs: "4px", sm: "6px", md: "10px", lg: "14px", xl: "20px" },
    fontSizes: {
      xs: scaledFontSize(13),
      sm: scaledFontSize(14),
      md: scaledFontSize(16),
      lg: scaledFontSize(18),
      xl: scaledFontSize(20),
    },
    lineHeights: { xs: "1.5", sm: "1.6", md: "1.7", lg: "1.7", xl: "1.65" },
    headings: {
      fontFamily: spaciousFontFamily,
      fontWeight: "700",
      sizes: {
        h1: { fontSize: "clamp(32px, 5vw, 52px)", lineHeight: "1.1" },
        h2: { fontSize: "clamp(24px, 3.2vw, 34px)", lineHeight: "1.2" },
        h3: { fontSize: scaledFontSize(20), lineHeight: "1.35" },
        h4: { fontSize: scaledFontSize(17), lineHeight: "1.4" },
      },
    },
  }),
)

/** 三套样式预设：紧凑的 compact、舒展的 comfortable、宽松的 spacious。 */
export const themes: Record<Preset, MantineThemeOverride> = { compact, comfortable, spacious }

/** createUiTheme 的选项，通常来自项目的设计令牌（theme/tokens.json）。 */
export interface UiThemeOptions {
  /** 样式预设，默认 comfortable。 */
  preset?: Preset
  /**
   * 品牌色：预设的名称（见 primaryColors，例如 sky-blue）或者颜色值（例如 #0f766e），默认是第一种预设 blue-gray。
   * 用 Mantine 官方的颜色生成器生成 10 级色板，输入的颜色按亮度落在其中一级。
   */
  primary?: PrimaryColor | (string & {})
  /** 亮色表面明度风格：crisp 为通透纯白主面（默认），soft 为低眩光柔光阶梯（适合长时盯屏的工作台与后台）。 */
  surface?: SurfaceStyle
  /** 中性灰阶色温：slate 为略冷中性灰（默认），warm 为微暖纸感石色（减少蓝光刺激）。 */
  neutral?: NeutralTone
  /** 基础圆角（像素），其他圆角按比例缩放。 */
  radius?: number
  /** 字体，不设置时使用系统字体。中文页面中，引号、省略号、破折号和间隔号仍由中文字体显示为全角。 */
  fontFamily?: string
  /** 日期时间的显示格式（dayjs 的写法），例如 MM/DD HH:mm，默认 YYYY-MM-DD HH:mm。表格、操作记录、通知中的时间都用它。 */
  datetimeFormat?: string
  /** 再合并的 Mantine 主题覆盖，用于令牌之外的调整。 */
  override?: MantineThemeOverride
}

/** 由预设和设计令牌生成 Mantine 主题，交给 UIProvider。 */
export function createUiTheme(options: UiThemeOptions = {}): MantineThemeOverride {
  const parts: MantineThemeOverride[] = [themes[options.preset ?? "comfortable"]]
  if (options.datetimeFormat || options.surface || options.neutral) {
    const m = layoutMetrics(parts[0] as { other?: Record<string, unknown> })
    parts.push({
      other: {
        tenon: {
          ...m,
          ...(options.datetimeFormat ? { datetimeFormat: options.datetimeFormat } : {}),
          ...(options.surface ? { surface: options.surface } : {}),
          ...(options.neutral ? { neutral: options.neutral } : {}),
        },
      },
    })
  }
  if (options.neutral === "warm") {
    parts.push({ colors: { gray: warm, dark: warmDark } })
  }
  if (options.primary) parts.push({ colors: { brand: palette(options.primary) } })
  if (options.radius !== undefined) {
    const r = options.radius
    parts.push({
      radius: {
        xs: `${Math.round(r * 0.5)}px`,
        sm: `${Math.round(r * 0.75)}px`,
        md: `${r}px`,
        lg: `${Math.round(r * 1.5)}px`,
        xl: `${r * 2}px`,
      },
    })
  }
  if (options.fontFamily) {
    const family = `${cjkPunctuation} ${options.fontFamily}`
    parts.push({ fontFamily: family, headings: { fontFamily: family } })
  }
  if (options.override) parts.push(options.override)
  return mergeThemeOverrides(...parts)
}

/** 主题中按密度排版用到的值；没有时（没有用 createUiTheme 或 themes）返回 comfortable 预设的值。 */
export function layoutMetrics(theme: { other?: Record<string, unknown> }): LayoutMetrics {
  return (theme.other?.tenon as LayoutMetrics | undefined) ?? (comfortable.other?.tenon as LayoutMetrics)
}

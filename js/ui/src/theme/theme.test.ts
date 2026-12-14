import { describe, expect, it } from "vitest"
import { createUiTheme, type Preset, palette, primaryColors, uiCssVariablesResolver } from "./theme"

const PRESETS: Preset[] = ["compact", "comfortable", "spacious"]

function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const clean = hex.replace("#", "")
    const rgb = [0, 2, 4].map((i) => {
      const s = Number.parseInt(clean.slice(i, i + 2), 16) / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0)
  }
  const la = lum(a)
  const lb = lum(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe("主题组件默认配置", () => {
  it("所有预设下浮层与状态点均采用移动端安全默认值", () => {
    for (const preset of PRESETS) {
      const theme = createUiTheme({ preset })
      const components = theme.components ?? {}

      expect(components.Popover?.defaultProps).toMatchObject({
        floatingStrategy: "fixed",
        middlewares: { flip: true, shift: { padding: 8 } },
      })
      expect(components.Combobox?.defaultProps).toMatchObject({
        position: "bottom-start",
      })
      expect(components.Tooltip?.defaultProps).toMatchObject({
        floatingStrategy: "fixed",
      })
      expect(components.Indicator?.defaultProps).toMatchObject({
        zIndex: 1,
      })
      expect(components.InputWrapper?.defaultProps).toMatchObject({
        inputWrapperOrder: ["label", "input", "description", "error"],
      })
    }
  })

  it("所有预设均使用独立的 tn-active 按下态类名", () => {
    for (const preset of PRESETS) {
      const theme = createUiTheme({ preset })
      expect(theme.activeClassName).toBe("tn-active")
    }
  })

  it("按预设注入控件基准高度并保持 compact 与 comfortable 字号正交一致", () => {
    const expectedHeight: Record<Preset, string> = {
      compact: "calc(34px + (var(--tn-font-scale, 1) - 1) * 16px)",
      comfortable: "calc(36px + (var(--tn-font-scale, 1) - 1) * 16px)",
      spacious: "calc(42px + (var(--tn-font-scale, 1) - 1) * 16px)",
    }

    const compactTheme = createUiTheme({ preset: "compact" })
    const comfortableTheme = createUiTheme({ preset: "comfortable" })
    expect(compactTheme.fontSizes).toEqual(comfortableTheme.fontSizes)
    expect(compactTheme.fontSizes).toEqual({
      xs: "calc(0.8125rem * var(--tn-font-scale, 1))",
      sm: "calc(0.90625rem * var(--tn-font-scale, 1))",
      md: "calc(1rem * var(--tn-font-scale, 1))",
      lg: "calc(1.125rem * var(--tn-font-scale, 1))",
      xl: "calc(1.3125rem * var(--tn-font-scale, 1))",
    })

    for (const preset of PRESETS) {
      const theme = createUiTheme({ preset })
      const resolved = uiCssVariablesResolver(theme as never)
      expect(resolved.variables["--tn-control-height"]).toBe(expectedHeight[preset])

      const controlSize = preset === "spacious" ? "md" : "sm"
      const checkSize = controlSize === "md" ? "sm" : "xs"
      const components = theme.components ?? {}
      expect(components.TagsInput?.defaultProps).toMatchObject({ size: controlSize })
      expect(components.ColorInput?.defaultProps).toMatchObject({ size: controlSize })
      expect(components.Autocomplete?.defaultProps).toMatchObject({ size: controlSize })
      expect(components.DateInput?.defaultProps).toMatchObject({ size: controlSize })
      expect(components.Radio?.defaultProps).toMatchObject({ size: checkSize })
    }
  })

  it("soft 表面与 warm 中性色注入低眩光五级表面变量并覆盖 Mantine 默认白面", () => {
    const softWarm = createUiTheme({ preset: "comfortable", surface: "soft", neutral: "warm" })
    const resolved = uiCssVariablesResolver(softWarm as never)

    expect(softWarm.colors?.gray?.[0]).toBe("#f7f6f2")
    expect(softWarm.colors?.gray?.[9]).toBe("#2c2b28")
    expect(softWarm.colors?.dark?.[7]).toBe("#1f1e1b")

    expect(resolved.light["--tn-shell"]).toBe("var(--mantine-color-gray-2)")
    expect(resolved.light["--tn-canvas"]).toBe("var(--mantine-color-gray-1)")
    expect(resolved.light["--tn-navbar"]).toBe("var(--mantine-color-gray-1)")
    expect(resolved.light["--tn-surface"]).toBe("var(--mantine-color-gray-0)")
    expect(resolved.light["--tn-surface-elevated"]).toBe("#fdfcf9")
    expect(resolved.light["--tn-input-filled-bg"]).toBe("var(--tn-surface-elevated)")
    expect(resolved.light["--tn-input-filled-bd"]).toBe("var(--tn-border-strong)")
    expect(resolved.light["--mantine-color-body"]).toBe("var(--tn-surface)")
    expect(resolved.light["--mantine-color-default"]).toBe("var(--tn-surface-elevated)")
    expect(resolved.light["--mantine-color-text"]).toBe("var(--tn-text)")

    const softSlate = createUiTheme({ preset: "comfortable", surface: "soft", neutral: "slate" })
    expect(uiCssVariablesResolver(softSlate as never).light["--tn-surface-elevated"]).toBe("#fcfcfd")

    const crisp = createUiTheme({ preset: "spacious" })
    expect(uiCssVariablesResolver(crisp as never).light["--mantine-color-body"]).toBeUndefined()
  })

  it("五个核心语义状态色在亮色填充态与文本态均满足 WCAG AA 对比度", () => {
    const statuses = ["green", "yellow", "deep-orange", "bright-blue", "red"] as const
    const warmTheme = createUiTheme({ preset: "comfortable", surface: "soft", neutral: "warm" })
    const warmSurface = warmTheme.colors?.gray?.[0] ?? "#f7f6f2"
    const resolved = uiCssVariablesResolver(warmTheme as never)

    for (const name of statuses) {
      const tuple = palette(name)
      expect(tuple[6]).toBe(primaryColors[name])
      expect(contrastRatio("#ffffff", tuple[6])).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(tuple[7], warmSurface)).toBeGreaterThanOrEqual(5.0)
      expect(resolved.light[`--mantine-color-${name}-text`]).toBe(`var(--mantine-color-${name}-7)`)
      expect(resolved.light[`--mantine-color-${name}-light-color`]).toBe(`var(--mantine-color-${name}-7)`)
      expect(resolved.dark[`--mantine-color-${name}-light`]).toBe(
        `color-mix(in srgb, var(--mantine-color-${name}-5) 16%, transparent)`,
      )
      expect(resolved.dark[`--mantine-color-${name}-light-color`]).toBe(`var(--mantine-color-${name}-3)`)
    }
  })

  it("暗色模式校准品牌与语义文字色、半透明浅底与弱文字对比度", () => {
    const warmTheme = createUiTheme({ preset: "comfortable", primary: "#6b4c8c", surface: "soft", neutral: "warm" })
    const resolved = uiCssVariablesResolver(warmTheme as never)
    const darkSurface = warmTheme.colors?.dark?.[7] ?? "#1f1e1b"
    const darkSubtle = warmTheme.colors?.dark?.[3] ?? "#76726a"
    const brandText = warmTheme.colors?.brand?.[3] ?? "#b19bc8"

    expect(contrastRatio(darkSubtle, darkSurface)).toBeGreaterThanOrEqual(3.4)
    expect(contrastRatio(brandText, darkSurface)).toBeGreaterThanOrEqual(5.5)
    expect(resolved.dark["--mantine-color-brand-text"]).toBe("var(--mantine-color-brand-3)")
    expect(resolved.dark["--mantine-color-brand-light-color"]).toBe("var(--mantine-color-brand-3)")
    expect(resolved.dark["--mantine-color-brand-light"]).toBe(
      "color-mix(in srgb, var(--mantine-color-brand-5) 16%, transparent)",
    )
    expect(resolved.dark["--mantine-color-default-border"]).toBe("var(--tn-border-strong)")
  })
})

import { describe, expect, it } from "vitest"
import { createUiTheme, type Preset, uiCssVariablesResolver } from "./theme"

const PRESETS: Preset[] = ["compact", "comfortable", "spacious"]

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
    }
  })

  it("所有预设均使用独立的 tn-active 按下态类名", () => {
    for (const preset of PRESETS) {
      const theme = createUiTheme({ preset })
      expect(theme.activeClassName).toBe("tn-active")
    }
  })

  it("按预设注入控件基准高度并补齐表单组件默认尺寸", () => {
    const expectedHeight: Record<Preset, string> = {
      compact: "32px",
      comfortable: "36px",
      spacious: "42px",
    }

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
})

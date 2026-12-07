import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  FONT_SCALE_FACTORS,
  FontScaleProvider,
  FontScaleScript,
  fontScaleFactor,
  isFontScale,
  useFontScale,
} from "./font-scale"

function Probe() {
  const { fontScale, scale, enabled } = useFontScale()
  return (
    <div data-scale={fontScale} data-factor={scale} data-enabled={String(enabled)}>
      {fontScale}
    </div>
  )
}

describe("font-scale", () => {
  it("校验字号档位并映射对应倍率", () => {
    expect(isFontScale("default")).toBe(true)
    expect(isFontScale("large")).toBe(true)
    expect(isFontScale("xlarge")).toBe(true)
    expect(isFontScale("small")).toBe(false)
    expect(fontScaleFactor("default")).toBe(1)
    expect(fontScaleFactor("large")).toBe(1.08)
    expect(fontScaleFactor("xlarge")).toBe(1.16)
    expect(FONT_SCALE_FACTORS).toEqual({ default: 1, large: 1.08, xlarge: 1.16 })
  })

  it("FontScaleScript 渲染带 nonce 的首帧内联脚本", () => {
    const html = renderToStaticMarkup(<FontScaleScript localStorageKey="app:font-scale" nonce="abc123" />)
    expect(html).toContain('nonce="abc123"')
    expect(html).toContain('data-tenon-font-scale-script="true"')
    expect(html).toContain("app:font-scale")
    expect(html).toContain("data-tn-font-scale")
  })

  it("FontScaleProvider 在传入 storageKey 时启用切换并透传默认档位", () => {
    const disabledHtml = renderToStaticMarkup(
      <FontScaleProvider>
        <Probe />
      </FontScaleProvider>,
    )
    expect(disabledHtml).toContain('data-scale="default"')
    expect(disabledHtml).toContain('data-factor="1"')
    expect(disabledHtml).toContain('data-enabled="false"')

    const enabledHtml = renderToStaticMarkup(
      <FontScaleProvider storageKey="app:font-scale" defaultFontScale="large">
        <Probe />
      </FontScaleProvider>,
    )
    expect(enabledHtml).toContain('data-scale="large"')
    expect(enabledHtml).toContain('data-factor="1.08"')
    expect(enabledHtml).toContain('data-enabled="true"')
  })
})

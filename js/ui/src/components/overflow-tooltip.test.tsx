import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { MantineProvider, Text } from "@mantine/core"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { computeTooltipPosition, OverflowTooltip } from "./overflow-tooltip"

const baseCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../base.css"), "utf8")

describe("computeTooltipPosition", () => {
  const viewport = { width: 1280, height: 800 }

  it("默认定位在目标元素正上方居中", () => {
    const pos = computeTooltipPosition(
      { top: 200, bottom: 220, left: 500, width: 100 },
      { width: 160, height: 28 },
      viewport,
    )
    expect(pos).toEqual({ top: 166, left: 470 })
  })

  it("上方空间不足时自动翻转到目标元素下方", () => {
    const pos = computeTooltipPosition(
      { top: 16, bottom: 36, left: 500, width: 100 },
      { width: 160, height: 28 },
      viewport,
    )
    expect(pos).toEqual({ top: 42, left: 470 })
  })

  it("目标贴近右侧边缘时水平位置限制在视口留白内", () => {
    const pos = computeTooltipPosition(
      { top: 200, bottom: 220, left: 1180, width: 90 },
      { width: 280, height: 40 },
      viewport,
    )
    expect(pos).toEqual({ top: 154, left: 992 })
  })

  it("目标贴近左侧边缘时水平位置不小于左留白", () => {
    const pos = computeTooltipPosition(
      { top: 200, bottom: 220, left: 4, width: 40 },
      { width: 200, height: 28 },
      viewport,
    )
    expect(pos).toEqual({ top: 166, left: 8 })
  })
})

describe("OverflowTooltip 渲染与样式", () => {
  it("服务端渲染正常输出子节点且不挂载多余浮层", () => {
    const html = renderToStaticMarkup(
      <MantineProvider>
        <OverflowTooltip>
          <Text size="sm" truncate>
            一段很长的示例文本
          </Text>
        </OverflowTooltip>
      </MantineProvider>,
    )
    expect(html).toContain("一段很长的示例文本")
    expect(html).not.toContain("tn-overflow-tooltip")
  })

  it("base.css 定义了 tn-overflow-tooltip 的深色气泡与防穿透样式", () => {
    expect(baseCss).toContain(".tn-overflow-tooltip")
    expect(baseCss).toContain("pointer-events: none;")
    expect(baseCss).toContain("var(--mantine-color-dark-filled)")
  })
})

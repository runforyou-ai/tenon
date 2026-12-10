import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { UIProvider } from "../../theme/provider"
import { InlineEditableField } from "./inline-editable"

function render(node: ReactNode): string {
  return renderToStaticMarkup(<UIProvider env="test">{node}</UIProvider>)
}

describe("InlineEditableField", () => {
  it("always 模式下未脏时只渲染输入框，不显示保存/取消操作条", () => {
    const single = render(<InlineEditableField value="工单标题" onSave={() => {}} label="标题" />)
    expect(single).toContain("tn-inline-editable")
    expect(single).toContain("标题")
    expect(single).toContain('value="工单标题"')
    expect(single).not.toContain(">保存<")
    expect(single).not.toContain(">取消<")

    const multi = render(<InlineEditableField value="备注正文" onSave={() => {}} multiline placeholder="填写备注" />)
    expect(multi).toContain("<textarea")
    expect(multi).toContain("备注正文")
    expect(multi).not.toContain(">保存<")
  })

  it("click 模式下非编辑态展示可点击文本，禁用态展示静态文本", () => {
    const clickable = render(
      <InlineEditableField value="示例摘要" onSave={() => {}} mode="click" placeholder="点击填写" />,
    )
    expect(clickable).toContain("tn-inline-editable-display")
    expect(clickable).toContain("示例摘要")
    expect(clickable).not.toContain("<input")

    const readOnly = render(
      <InlineEditableField value="" onSave={() => {}} mode="click" placeholder="暂无说明" readOnly />,
    )
    expect(readOnly).toContain("tn-inline-editable-static")
    expect(readOnly).toContain("暂无说明")
    expect(readOnly).not.toContain("tn-inline-editable-display")
  })

  it("支持自定义 renderDisplay 与 renderInput", () => {
    const customDisplay = render(
      <InlineEditableField
        value="42"
        onSave={() => {}}
        mode="click"
        renderDisplay={({ value }) => <span data-custom-display="true">#{value}</span>}
      />,
    )
    expect(customDisplay).toContain('data-custom-display="true"')
    expect(customDisplay).toContain("#42")

    const customInput = render(
      <InlineEditableField
        value="100"
        onSave={() => {}}
        label="金额"
        renderInput={({ value }) => <input data-custom-input="true" defaultValue={value} />}
      />,
    )
    expect(customInput).toContain("金额")
    expect(customInput).toContain('data-custom-input="true"')
    expect(customInput).toContain('value="100"')
  })
})

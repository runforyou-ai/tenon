import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { UIProvider } from "../../theme/provider"
import { MarkdownEditor } from "./markdown-editor"

describe("MarkdownEditor SSR 渲染", () => {
  it("默认使用框架内置文案并支持可选 labels 覆盖与可选预览模式", () => {
    const html = renderToStaticMarkup(
      <UIProvider env="test">
        <MarkdownEditor value="# 标题" onChange={() => {}} label="正文" renderPreview={(md) => <div>{md}</div>} />
      </UIProvider>,
    )
    expect(html).toContain("tn-md-editor-wrapper")
    expect(html).toContain("正文")
    expect(html).toContain("可视化")
    expect(html).toContain("源码")
    expect(html).toContain("预览")

    const custom = renderToStaticMarkup(
      <UIProvider env="test">
        <MarkdownEditor value="" onChange={() => {}} labels={{ modeVisual: "富文本" }} />
      </UIProvider>,
    )
    expect(custom).toContain("富文本")
    expect(custom).toContain("源码")
    expect(custom).not.toContain("预览")
  })
})

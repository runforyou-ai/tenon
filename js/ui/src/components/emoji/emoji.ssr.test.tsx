import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { UIProvider } from "../../theme/provider"
import { EmojiPickerButton } from "./emoji-picker"

describe("EmojiPickerButton", () => {
  it("默认使用框架内置文案渲染触发按钮并支持部分覆盖", () => {
    const html = renderToStaticMarkup(
      <UIProvider env="test">
        <EmojiPickerButton onSelect={() => {}} />
      </UIProvider>,
    )
    expect(html).toContain('aria-label="插入表情"')

    const custom = renderToStaticMarkup(
      <UIProvider env="test">
        <EmojiPickerButton onSelect={() => {}} labels={{ trigger: "选择表情" }} />
      </UIProvider>,
    )
    expect(custom).toContain('aria-label="选择表情"')
  })
})

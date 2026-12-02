import { describe, expect, it } from "vitest"
import { computeKeyboardHeight } from "./viewport"

describe("computeKeyboardHeight", () => {
  it("忽略低于阈值的浏览器地址栏或安全区微小变化", () => {
    expect(computeKeyboardHeight(844, 844)).toBe(0)
    expect(computeKeyboardHeight(844, 790)).toBe(0)
    expect(computeKeyboardHeight(844, 765)).toBe(0)
  })

  it("软键盘弹出超过阈值时准确返回键盘高度，不受视觉视口滚动影响", () => {
    expect(computeKeyboardHeight(844, 520, 1)).toBe(324)
    expect(computeKeyboardHeight(844, 500, 1)).toBe(344)
    expect(computeKeyboardHeight(844, 764, 1)).toBe(80)
  })

  it("双指缩放态下返回 0，不误判为软键盘打开", () => {
    expect(computeKeyboardHeight(844, 500, 1.5)).toBe(0)
  })
})

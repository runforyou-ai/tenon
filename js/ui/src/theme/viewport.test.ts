import { describe, expect, it } from "vitest"
import { computeKeyboardHeight } from "./viewport"

describe("computeKeyboardHeight", () => {
  it("忽略低于阈值的浏览器地址栏或安全区微小变化", () => {
    expect(computeKeyboardHeight(844, 844, 0)).toBe(0)
    expect(computeKeyboardHeight(844, 790, 0)).toBe(0)
    expect(computeKeyboardHeight(844, 765, 0)).toBe(0)
  })

  it("软键盘弹出超过阈值时准确返回键盘高度并扣除 offsetTop", () => {
    expect(computeKeyboardHeight(844, 520, 0)).toBe(324)
    expect(computeKeyboardHeight(844, 500, 44)).toBe(300)
  })
})

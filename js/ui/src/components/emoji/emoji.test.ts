import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  EMOJI_ITEMS,
  filterEmojis,
  insertTextAtSelection,
  isEmojiOnly,
  readRecentEmojis,
  recordRecentEmoji,
} from "./utils"

describe("emoji data integrity", () => {
  it("内置常用表情数据无重复且分组与关键词完整", () => {
    const seen = new Set<string>()
    expect(EMOJI_ITEMS.length).toBeGreaterThanOrEqual(140)
    for (const item of EMOJI_ITEMS) {
      expect(item.e.length).toBeGreaterThan(0)
      expect(item.k.trim().length).toBeGreaterThan(0)
      expect(seen.has(item.e)).toBe(false)
      seen.add(item.e)
    }
  })
})

describe("insertTextAtSelection", () => {
  it("句首、句中插入与选区替换返回正确文本与 UTF-16 光标位置", () => {
    expect(insertTextAtSelection("hello", "😊", 0, 0)).toEqual({
      value: "😊hello",
      caret: 2,
      inserted: true,
    })

    expect(insertTextAtSelection("你好世界", "👍", 2, 2)).toEqual({
      value: "你好👍世界",
      caret: 4,
      inserted: true,
    })

    expect(insertTextAtSelection("你好世界", "🎉", 1, 3)).toEqual({
      value: "你🎉界",
      caret: 3,
      inserted: true,
    })

    const family = "👨‍👩‍👧‍👦"
    expect(insertTextAtSelection("hi ", family, 3, 3)).toEqual({
      value: `hi ${family}`,
      caret: 3 + family.length,
      inserted: true,
    })
  })

  it("超出 maxLength 时拒绝插入且不截断代理对", () => {
    const res = insertTextAtSelection("1234", "😊", 4, 4, 5)
    expect(res).toEqual({
      value: "1234",
      caret: 4,
      inserted: false,
    })
  })
})

describe("isEmojiOnly", () => {
  it("正确区分纯 Emoji 与含文字/数字的文本", () => {
    expect(isEmojiOnly("")).toBe(false)
    expect(isEmojiOnly("   \n\t ")).toBe(false)
    expect(isEmojiOnly("😀")).toBe(true)
    expect(isEmojiOnly("❤️")).toBe(true)
    expect(isEmojiOnly("  😊 🙏\n🎉 ")).toBe(true)
    expect(isEmojiOnly("👍🏻")).toBe(true)
    expect(isEmojiOnly("👨‍👩‍👧‍👦")).toBe(true)
    expect(isEmojiOnly("🇨🇳")).toBe(true)
    expect(isEmojiOnly("1️⃣")).toBe(true)
    expect(isEmojiOnly("好的 😊")).toBe(false)
    expect(isEmojiOnly("ok 👍")).toBe(false)
    expect(isEmojiOnly("12345")).toBe(false)
    expect(isEmojiOnly("???")).toBe(false)
    expect(isEmojiOnly("1️⃣ 2")).toBe(false)
  })
})

describe("filterEmojis", () => {
  it("支持英文、中文、表情本身及多词组合检索", () => {
    expect(filterEmojis("").length).toBe(EMOJI_ITEMS.length)
    expect(filterEmojis("感谢").some((item) => item.e === "🙏")).toBe(true)
    expect(filterEmojis("thumbs up").some((item) => item.e === "👍")).toBe(true)
    expect(filterEmojis("😊").some((item) => item.e === "😊")).toBe(true)
    expect(filterEmojis("不存在的关键词_xyz")).toEqual([])
  })
})

describe("recent emojis storage", () => {
  const store = new Map<string, string>()
  let hadWindow = false
  let originalWindowDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    store.clear()
    hadWindow = Object.hasOwn(globalThis, "window")
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window")
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v)
          },
        },
      },
    })
  })

  afterEach(() => {
    if (hadWindow && originalWindowDescriptor) {
      Object.defineProperty(globalThis, "window", originalWindowDescriptor)
    } else {
      delete (globalThis as { window?: unknown }).window
    }
  })

  it("按 LRU 置顶去重并限制最多条数", () => {
    const key = "test:recent"
    expect(readRecentEmojis(key)).toEqual([])
    recordRecentEmoji(key, "👍", 3)
    recordRecentEmoji(key, "❤️", 3)
    recordRecentEmoji(key, "🎉", 3)
    recordRecentEmoji(key, "🙏", 3)
    expect(readRecentEmojis(key)).toEqual(["🙏", "🎉", "❤️"])
    recordRecentEmoji(key, "❤️", 3)
    expect(readRecentEmojis(key)).toEqual(["❤️", "🙏", "🎉"])
  })
})

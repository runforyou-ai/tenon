import { type RefObject, useCallback, useRef } from "react"
import rawData from "./data.json"

/** EmojiGroupId 是内置常用表情的实体分组标识。 */
export type EmojiGroupId = "smileys" | "gestures" | "hearts" | "celebration" | "objects"

/** EmojiCategoryId 包含“最近使用”及全部实体表情分组标识。 */
export type EmojiCategoryId = "recent" | EmojiGroupId

/** EmojiItem 表示一条可选的常用 Emoji 及其分组和搜索关键词。 */
export interface EmojiItem {
  /** Unicode Emoji 字符。 */
  e: string
  /** 所属分组标识。 */
  c: EmojiGroupId
  /** 中英文检索关键词。 */
  k: string
}

/** DEFAULT_RECENT_EMOJIS 是本地尚无历史记录时“最近使用”分组展示的默认高频表情。 */
export const DEFAULT_RECENT_EMOJIS: readonly string[] = ["😊", "😂", "👍", "❤️", "🙏", "👌", "🎉", "😄"]

/** EMOJI_GROUP_ORDER 定义实体分组在面板中的展示顺序。 */
export const EMOJI_GROUP_ORDER: readonly EmojiGroupId[] = ["smileys", "gestures", "hearts", "celebration", "objects"]

/** EMOJI_ITEMS 是精选常用表情全量列表。 */
export const EMOJI_ITEMS: readonly EmojiItem[] = rawData as EmojiItem[]

/** EMOJI_GROUPS 按 EMOJI_GROUP_ORDER 聚合每个分组下的表情列表。 */
export const EMOJI_GROUPS: Record<EmojiGroupId, readonly EmojiItem[]> = (() => {
  const grouped: Record<EmojiGroupId, EmojiItem[]> = {
    smileys: [],
    gestures: [],
    hearts: [],
    celebration: [],
    objects: [],
  }
  for (const item of EMOJI_ITEMS) {
    grouped[item.c].push(item)
  }
  return grouped
})()

/** insertTextAtSelection 在选区 [start, end) 处插入文本，并在超长时拒绝插入以避免截断 UTF-16 代理对。 */
export function insertTextAtSelection(
  current: string,
  insert: string,
  start: number,
  end: number,
  maxLength?: number,
): { value: string; caret: number; inserted: boolean } {
  const safeStart = Math.max(0, Math.min(start, current.length))
  const safeEnd = Math.max(safeStart, Math.min(end, current.length))
  const next = current.slice(0, safeStart) + insert + current.slice(safeEnd)
  if (maxLength !== undefined && next.length > maxLength) {
    return { value: current, caret: safeEnd, inserted: false }
  }
  return { value: next, caret: safeStart + insert.length, inserted: true }
}

/** filterEmojis 按空格分隔的多关键词（不区分大小写）过滤表情列表。 */
export function filterEmojis(query: string, items: readonly EmojiItem[] = EMOJI_ITEMS): EmojiItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return [...items]
  return items.filter((item) => {
    const haystack = item.k.toLowerCase()
    return tokens.every((tok) => item.e.includes(tok) || haystack.includes(tok))
  })
}

/** readRecentEmojis 从 localStorage 读取最近使用的 Emoji 列表；无记录或不可用时返回空数组。 */
export function readRecentEmojis(storageKey: string): string[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === "string" && x.length > 0)
  } catch {
    return []
  }
}

/** recordRecentEmoji 将 emoji 置顶写入最近使用列表并截断至 limit 条。 */
export function recordRecentEmoji(storageKey: string, emoji: string, limit = 16): string[] {
  const prev = readRecentEmojis(storageKey)
  const next = [emoji, ...prev.filter((x) => x !== emoji)].slice(0, limit)
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // 隐私模式或存储受限时保留内存结果，继续输入流程。
    }
  }
  return next
}

/** useSelectionMemory 记忆文本框失焦前的最后光标选区，供点击工具栏按钮时精确插入。 */
export function useSelectionMemory(ref: RefObject<HTMLTextAreaElement | null>) {
  const selectionRef = useRef<{ start: number; end: number } | null>(null)

  const sync = useCallback(() => {
    const el = ref.current
    if (!el) return
    if (typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      selectionRef.current = { start: el.selectionStart, end: el.selectionEnd }
    }
  }, [ref])

  const get = useCallback(
    (fallbackLen: number): { start: number; end: number } => {
      const el = ref.current
      if (el && typeof document !== "undefined" && document.activeElement === el) {
        const start = el.selectionStart ?? fallbackLen
        const end = el.selectionEnd ?? start
        return { start, end }
      }
      const saved = selectionRef.current
      if (saved) {
        const start = Math.max(0, Math.min(saved.start, fallbackLen))
        const end = Math.max(start, Math.min(saved.end, fallbackLen))
        return { start, end }
      }
      return { start: fallbackLen, end: fallbackLen }
    },
    [ref],
  )

  const setCaret = useCallback((caret: number) => {
    selectionRef.current = { start: caret, end: caret }
  }, [])

  return { sync, get, setCaret }
}

/** UseEmojiTextareaInsertOptions 是文本域表情插入钩子的配置项。 */
export interface UseEmojiTextareaInsertOptions {
  /** 目标文本域引用。 */
  ref: RefObject<HTMLTextAreaElement | null>
  /** 当前受控文本值的最新引用。 */
  valueRef: RefObject<string>
  /** 最大字符数限制，超出时拒绝插入以防截断代理对。 */
  maxLength?: number
  /** 插入后是否恢复文本框焦点与光标位置（桌面端默认 true，移动端可设 false 保持软键盘收起）。 */
  preserveFocus?: boolean
  /** 表情成功插入后回传新文本与新光标位置。 */
  onApplied: (nextValue: string, nextCaret: number) => void
}

/**
 * useEmojiTextareaInsert 管理文本域的失焦前选区记忆，并在点选表情时将其安全插入原光标位置，
 * 桌面端同步恢复焦点与光标，移动端可关闭 preserveFocus 顺延记忆光标以便连续点选。
 */
export function useEmojiTextareaInsert({
  ref,
  valueRef,
  maxLength,
  preserveFocus = true,
  onApplied,
}: UseEmojiTextareaInsertOptions) {
  const selection = useSelectionMemory(ref)

  const insertEmoji = useCallback(
    (emoji: string) => {
      const current = valueRef.current
      const { start, end } = selection.get(current.length)
      const res = insertTextAtSelection(current, emoji, start, end, maxLength)
      if (!res.inserted) return
      selection.setCaret(res.caret)
      onApplied(res.value, res.caret)
      if (preserveFocus) {
        requestAnimationFrame(() => {
          const el = ref.current
          if (!el) return
          el.focus()
          el.setSelectionRange(res.caret, res.caret)
        })
      }
    },
    [maxLength, onApplied, preserveFocus, ref, selection, valueRef],
  )

  return {
    syncSelection: selection.sync,
    insertEmoji,
  }
}

const BMP_EMOJI_SET = new Set([
  0x00a9, 0x00ae, 0x203c, 0x2049, 0x2122, 0x2139, 0x21a9, 0x21aa, 0x231a, 0x231b, 0x2328, 0x23cf, 0x24c2, 0x25aa,
  0x25ab, 0x25b6, 0x25c0, 0x2934, 0x2935, 0x2b1b, 0x2b1c, 0x2b50, 0x2b55, 0x3030, 0x303d, 0x3297, 0x3299,
])

function isKeycapBase(cp: number): boolean {
  return cp === 0x23 || cp === 0x2a || (cp >= 0x30 && cp <= 0x39)
}

function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff
}

function isTagChar(cp: number): boolean {
  return cp >= 0xe0020 && cp <= 0xe007e
}

function isSkinToneModifier(cp: number): boolean {
  return cp >= 0x1f3fb && cp <= 0x1f3ff
}

function isEmojiBaseCodePoint(cp: number): boolean {
  if (cp >= 0x1f000 && cp <= 0x1faff) {
    return !isRegionalIndicator(cp) && !isSkinToneModifier(cp)
  }
  if (cp >= 0x2600 && cp <= 0x27bf) {
    return true
  }
  if (
    (cp >= 0x2194 && cp <= 0x2199) ||
    (cp >= 0x23e9 && cp <= 0x23f3) ||
    (cp >= 0x23f8 && cp <= 0x23fa) ||
    (cp >= 0x25fb && cp <= 0x25fe) ||
    (cp >= 0x2b05 && cp <= 0x2b07)
  ) {
    return true
  }
  return BMP_EMOJI_SET.has(cp)
}

function isWhitespaceCodePoint(cp: number): boolean {
  return /\s/.test(String.fromCodePoint(cp))
}

function consumeEmojiSequence(cps: number[], start: number): number {
  let i = start + 1
  for (;;) {
    while (i < cps.length && (cps[i] === 0xfe0e || cps[i] === 0xfe0f || isSkinToneModifier(cps[i]))) {
      i++
    }
    if (i < cps.length && cps[i] === 0x200d) {
      if (i + 1 >= cps.length || !isEmojiBaseCodePoint(cps[i + 1])) {
        return -1
      }
      i += 2
      continue
    }
    return i
  }
}

/** isEmojiOnly 判断文本在去除首尾空白后是否只包含 Emoji 表情序列。 */
export function isEmojiOnly(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const cps: number[] = []
  for (const ch of trimmed) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined) cps.push(cp)
  }
  let hasEmoji = false
  for (let i = 0; i < cps.length; ) {
    const cp = cps[i]
    if (isWhitespaceCodePoint(cp)) {
      i++
      continue
    }
    if (isKeycapBase(cp)) {
      let next = i + 1
      if (next < cps.length && cps[next] === 0xfe0f) next++
      if (next >= cps.length || cps[next] !== 0x20e3) return false
      hasEmoji = true
      i = next + 1
      continue
    }
    if (isRegionalIndicator(cp)) {
      if (i + 1 >= cps.length || !isRegionalIndicator(cps[i + 1])) return false
      hasEmoji = true
      i += 2
      continue
    }
    if (cp === 0x1f3f4 && i + 1 < cps.length && isTagChar(cps[i + 1])) {
      let next = i + 1
      while (next < cps.length && isTagChar(cps[next])) next++
      if (next >= cps.length || cps[next] !== 0xe007f) return false
      hasEmoji = true
      i = next + 1
      continue
    }
    if (!isEmojiBaseCodePoint(cp)) return false
    const nextIdx = consumeEmojiSequence(cps, i)
    if (nextIdx < 0) return false
    hasEmoji = true
    i = nextIdx
  }
  return hasEmoji
}

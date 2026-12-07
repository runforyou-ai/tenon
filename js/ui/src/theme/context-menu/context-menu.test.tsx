import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"
import { zhCN } from "../../i18n/zh-CN"
import {
  CONTEXT_MENU_PRIORITY,
  type ContextMenuContribution,
  type ContextMenuSnapshot,
  formatShortcut,
  normalizeContextMenu,
  resolveContextMenuContribution,
} from "./model"
import { buildPrimitiveSections } from "./primitives"
import {
  collectContextMenuFromPath,
  findLongPressContextMenuTarget,
  hasLongPressContextMenu,
  hasRegisteredContextMenu,
  LONG_PRESS_ATTR,
  registerContextMenu,
} from "./registry"

const baseCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../base.css"), "utf8")

function t(id: keyof typeof zhCN): string {
  return zhCN[id]
}

function emptySnapshot(overrides: Partial<ContextMenuSnapshot> = {}): ContextMenuSnapshot {
  return {
    x: 100,
    y: 120,
    target: null,
    targetElement: null,
    selectionText: "",
    selectionRange: null,
    linkHref: null,
    linkElement: null,
    imageSrc: null,
    imageAlt: "",
    imageElement: null,
    editable: null,
    source: "pointer",
    ...overrides,
  }
}

describe("上下文菜单数据管线 normalizeContextMenu", () => {
  it("按优先级排序分段、合并同 id 分段，并自动将危险项归入底部独立分段", () => {
    const noop = () => {}
    const contributions: ContextMenuContribution[] = [
      {
        sections: [
          {
            id: "conversation",
            priority: CONTEXT_MENU_PRIORITY.primary,
            entries: [
              { type: "item", id: "reply", label: "回复", onSelect: noop },
              { type: "item", id: "delete", label: "删除", danger: true, onSelect: noop },
            ],
          },
          {
            id: "edit",
            priority: CONTEXT_MENU_PRIORITY.edit,
            entries: [{ type: "item", id: "copy", label: "复制", onSelect: noop }],
          },
        ],
      },
      {
        sections: [
          {
            id: "conversation",
            priority: CONTEXT_MENU_PRIORITY.primary,
            entries: [
              { type: "item", id: "reply", label: "外层重复回复", onSelect: noop },
              { type: "item", id: "archive", label: "归档", onSelect: noop },
            ],
          },
        ],
      },
    ]

    const result = normalizeContextMenu(contributions)
    expect(result.map((s) => s.id)).toEqual(["edit", "conversation", "__danger__"])
    expect(result[1].entries.map((e) => e.id)).toEqual(["reply", "archive"])
    expect((result[1].entries[0] as { label: string }).label).toBe("回复")
    expect(result[2].entries.map((e) => e.id)).toEqual(["delete"])
  })

  it("支持 mode=replace 截断更外层贡献，并裁剪空分组、空子菜单与空单选组", () => {
    const noop = () => {}
    const result = normalizeContextMenu([
      {
        mode: "replace",
        sections: [
          {
            id: "inner",
            entries: [
              { type: "item", id: "open", label: "打开", onSelect: noop },
              { type: "submenu", id: "empty-sub", label: "空子菜单", entries: () => [] },
              { type: "radio-group", id: "empty-radio", value: "", options: [], onChange: noop },
            ],
          },
          { id: "empty-sec", entries: [] },
        ],
      },
      {
        sections: [{ id: "outer", entries: [{ type: "item", id: "outer-item", label: "外层", onSelect: noop }] }],
      },
    ])

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe("inner")
    expect(result[0].entries.map((e) => e.id)).toEqual(["open"])
  })

  it("简写 resolveContextMenuContribution 兼容数组与空值", () => {
    const noop = () => {}
    expect(resolveContextMenuContribution(null)).toBeNull()
    expect(resolveContextMenuContribution([])).toBeNull()

    const fromEntries = resolveContextMenuContribution([{ type: "item", id: "a", label: "A", onSelect: noop }])
    expect(fromEntries?.sections).toHaveLength(1)
    expect(fromEntries?.sections[0].entries).toHaveLength(1)

    const fromSections = resolveContextMenuContribution([
      { id: "s1", entries: [{ type: "item", id: "a", label: "A", onSelect: noop }] },
    ])
    expect(fromSections?.sections[0].id).toBe("s1")
  })

  it("支持 action-row 配合 quick 优先级排在常规段之前，按 id 去重并裁剪空行", () => {
    const noop = () => {}
    const result = normalizeContextMenu([
      {
        sections: [
          {
            id: "main",
            priority: CONTEXT_MENU_PRIORITY.primary,
            entries: [{ type: "item", id: "reply", label: "回复", onSelect: noop }],
          },
          {
            id: "quick",
            priority: CONTEXT_MENU_PRIORITY.quick,
            entries: [
              {
                type: "action-row",
                id: "reactions",
                items: [
                  { id: "like", label: "👍", icon: "👍", active: true, onSelect: noop },
                  { id: "like", label: "👍", icon: "👍", onSelect: noop },
                  { id: "heart", label: "❤️", icon: "❤️", onSelect: noop },
                ],
              },
              {
                type: "action-row",
                id: "empty-row",
                items: [],
              },
            ],
          },
        ],
      },
    ])

    expect(result.map((s) => s.id)).toEqual(["quick", "main"])
    expect(result[0].entries).toHaveLength(1)
    const row = result[0].entries[0] as Extract<(typeof result)[0]["entries"][number], { type: "action-row" }>
    expect(row.items.map((item) => item.id)).toEqual(["like", "heart"])
    expect(row.items[0].active).toBe(true)
  })
})

describe("快捷键格式化 formatShortcut", () => {
  it("按平台格式化修饰键", () => {
    expect(formatShortcut("Mod+C", true)).toBe("⌘C")
    expect(formatShortcut("Mod+Shift+K", true)).toBe("⌘⇧K")
    expect(formatShortcut("Mod+C", false)).toBe("Ctrl+C")
    expect(formatShortcut("Mod+Shift+K", false)).toBe("Ctrl+Shift+K")
  })
})

describe("内置原语 buildPrimitiveSections", () => {
  it("非输入态有选区与链接时自动产出复制和链接操作", () => {
    const sections = buildPrimitiveSections(
      emptySnapshot({
        selectionText: "订单编号 #1001",
        linkHref: "https://example.com/orders/1001",
      }),
      t,
    )
    expect(sections.map((s) => s.id)).toEqual(["tenon.selection", "tenon.link"])
    expect(sections[0].entries[0].id).toBe("tenon.primitive.copy")
    expect(sections[1].entries.map((e) => e.id)).toEqual(["tenon.primitive.open_link", "tenon.primitive.copy_link"])
  })

  it("可编辑控件按只读与选区状态准确计算剪切、复制、粘贴与全选可用态", () => {
    const fakeInput = { focus: vi.fn() } as unknown as HTMLInputElement
    const sections = buildPrimitiveSections(
      emptySnapshot({
        editable: {
          element: fakeInput,
          isContentEditable: false,
          readOnly: false,
          disabled: false,
          hasSelection: false,
          selectedText: "",
          selectionStart: 3,
          selectionEnd: 3,
          canSelectAll: true,
        },
      }),
      t,
    )
    expect(sections).toHaveLength(1)
    expect(sections[0].id).toBe("tenon.edit")
    const byId = Object.fromEntries(sections[0].entries.map((e) => [e.id, e]))
    expect((byId["tenon.primitive.cut"] as { disabled?: boolean }).disabled).toBe(true)
    expect((byId["tenon.primitive.copy"] as { disabled?: boolean }).disabled).toBe(true)
    expect((byId["tenon.primitive.paste"] as { disabled?: boolean }).disabled).toBe(false)
    expect((byId["tenon.primitive.select_all"] as { disabled?: boolean }).disabled).toBe(false)
  })
})

describe("节点注册表与样式完整性", () => {
  it("无 DOM 环境下 collectContextMenuFromPath 安全返回空集合且注销生效", () => {
    class FakeElement {}
    const origHTMLElement = globalThis.HTMLElement
    // 仅在单测中临时注入最小 HTMLElement 构造器，验证 WeakMap 冒泡采集与注销。
    globalThis.HTMLElement = FakeElement as unknown as typeof HTMLElement
    try {
      const inner = new FakeElement() as unknown as HTMLElement
      const outer = new FakeElement() as unknown as HTMLElement
      const unsubInner = registerContextMenu(inner, () => ({
        sections: [{ id: "inner", entries: [{ type: "item", id: "i", label: "内层", onSelect: () => {} }] }],
      }))
      const unsubOuter = registerContextMenu(outer, () => ({
        sections: [{ id: "outer", entries: [{ type: "item", id: "o", label: "外层", onSelect: () => {} }] }],
      }))

      const collected = collectContextMenuFromPath([inner, outer], emptySnapshot())
      expect(collected.contributions).toHaveLength(2)
      expect(collected.highlightTarget).toBe(inner)

      unsubInner()
      const afterUnsub = collectContextMenuFromPath([inner, outer], emptySnapshot())
      expect(afterUnsub.contributions).toHaveLength(1)
      expect(afterUnsub.highlightTarget).toBe(outer)
      unsubOuter()

      const bubble = new FakeElement() as unknown as HTMLElement
      const unsubBubble = registerContextMenu(
        bubble,
        () => ({
          sections: [{ id: "msg", entries: [{ type: "item", id: "copy", label: "复制", onSelect: () => {} }] }],
        }),
        { longPress: false },
      )
      expect(hasRegisteredContextMenu([bubble])).toBe(true)
      expect(hasLongPressContextMenu([bubble])).toBe(false)
      expect(findLongPressContextMenuTarget([bubble])).toBeNull()
      unsubBubble()

      // 带属性方法的节点验证长按属性自动挂载与注销清理。
      const attrs = new Map<string, string>()
      const attrEl = Object.assign(new FakeElement(), {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      }) as unknown as HTMLElement
      const unsubAttr = registerContextMenu(attrEl, () => ({
        sections: [{ id: "msg", entries: [{ type: "item", id: "copy", label: "复制", onSelect: () => {} }] }],
        selectableText: "测试消息内容",
      }))
      expect(attrs.get(LONG_PRESS_ATTR)).toBe("true")
      expect(findLongPressContextMenuTarget([attrEl])).toBe(attrEl)
      unsubAttr()
      expect(attrs.has(LONG_PRESS_ATTR)).toBe(false)
    } finally {
      globalThis.HTMLElement = origHTMLElement
    }
  })

  it("base.css 定义了上下文菜单与语义主体高亮样式", () => {
    expect(baseCss).toContain(".tn-context-menu-dropdown")
    expect(baseCss).toContain(".tn-context-menu-dropdown .mantine-Menu-itemIndicator")
    expect(baseCss).toContain(".tn-context-menu-option-content")
    expect(baseCss).toContain(".tn-context-menu-option-icon")
    expect(baseCss).toContain(".tn-context-menu-shortcut")
    expect(baseCss).toContain(".tn-context-menu-action-row")
    expect(baseCss).toContain(".tn-context-menu-action-btn")
    expect(baseCss).toContain('[data-context-menu-open="true"]')
    expect(baseCss).toContain('[data-tn-context-menu-longpress="true"]')
    expect(baseCss).toContain('[data-tn-context-menu-pressing="true"]')
    expect(baseCss).toContain(".tn-context-menu-select-text")
  })
})

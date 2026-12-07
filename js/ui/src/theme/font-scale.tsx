// 排版字号缩放：独立于空间密度的纯文字倍率（default 1.0、large 1.08、xlarge 1.16），
// 仅缩放字号、行高与控件基准高度，不膨胀页面边距与布局栏宽。
// 配合 FontScaleScript 在首帧绘制前写入 document.documentElement，避免刷新闪烁。

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"

/** 排版字号档位：default（1.0 标准）、large（1.08 较大）、xlarge（1.16 大）。 */
export type FontScale = "default" | "large" | "xlarge"

/** 各字号档位对应的纯排版倍率，与 base.css 中的 --tn-font-scale 保持一致。 */
export const FONT_SCALE_FACTORS: Record<FontScale, number> = {
  default: 1,
  large: 1.08,
  xlarge: 1.16,
}

/** 合法字号档位的有序列表。 */
export const FONT_SCALES: readonly FontScale[] = ["default", "large", "xlarge"]

/** 判断任意值是否为有效的 FontScale 档位。 */
export function isFontScale(value: unknown): value is FontScale {
  return value === "default" || value === "large" || value === "xlarge"
}

/** 返回指定字号档位对应的数值倍率。 */
export function fontScaleFactor(scale: FontScale): number {
  return FONT_SCALE_FACTORS[scale]
}

/** 将字号档位写入 document.documentElement 的 data-tn-font-scale 属性。 */
function applyFontScaleToDocument(scale: FontScale): void {
  if (typeof document === "undefined") return
  document.documentElement.setAttribute("data-tn-font-scale", scale)
}

/** 从 localStorage 读取持久化的字号档位，缺失或非法时回退到 fallback。 */
function readStoredFontScale(key: string | undefined, fallback: FontScale): FontScale {
  if (!key || typeof window === "undefined") return fallback
  try {
    const raw = window.localStorage.getItem(key)
    return isFontScale(raw) ? raw : fallback
  } catch {
    return fallback
  }
}

/** 将字号档位写入 localStorage。 */
function writeStoredFontScale(key: string | undefined, value: FontScale): void {
  if (!key || typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式或存储受限时忽略持久化失败，保留本次会话内生效。
  }
}

/** FontScaleScript 的选项。 */
export interface FontScaleScriptProps {
  /** 保存字号档位的 localStorage 键，与 UIProvider 的 fontScaleKey 一致。 */
  localStorageKey: string
  /** 没有保存记录时的默认档位，默认 "default"。 */
  defaultFontScale?: FontScale
  /** 请求的 CSP nonce，来自 router.ssr.nonce。 */
  nonce?: string
}

/**
 * 在 HTML <head> 中注入同步内联脚本，在首帧绘制前恢复用户保存的字号档位并写入 data-tn-font-scale，
 * 避免 SSR 水合后的字号跳变。
 */
export function FontScaleScript({
  localStorageKey,
  defaultFontScale = "default",
  nonce,
}: FontScaleScriptProps): ReactNode {
  const script = `try{var s=window.localStorage.getItem(${JSON.stringify(localStorageKey)});var v=(s==="default"||s==="large"||s==="xlarge")?s:${JSON.stringify(defaultFontScale)};document.documentElement.setAttribute("data-tn-font-scale",v);}catch(e){}`
  return (
    <script
      nonce={nonce}
      data-tenon-font-scale-script="true"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: 同步注入首帧字号初始化脚本，内容仅由编译期常量与 JSON.stringify 生成
      dangerouslySetInnerHTML={{ __html: script }}
    />
  )
}

/** FontScaleContext 暴露的当前字号状态与切换方法。 */
export interface FontScaleContextValue {
  /** 当前生效的字号档位。 */
  fontScale: FontScale
  /** 当前字号档位对应的数值倍率（1、1.08 或 1.16），供虚拟列表等高度估算使用。 */
  scale: number
  /** 切换字号档位，并同步写入 document 与本地存储（或受控回调）。 */
  setFontScale: (next: FontScale) => void
  /** 是否已在 Provider 上启用用户可切换字号（配置了 fontScaleKey 或 onFontScaleChange）。 */
  enabled: boolean
}

const FontScaleContext = createContext<FontScaleContextValue>({
  fontScale: "default",
  scale: 1,
  setFontScale: () => {},
  enabled: false,
})

/** FontScaleProvider 的选项。 */
export interface FontScaleProviderProps {
  /** 默认字号档位，默认 "default"。 */
  defaultFontScale?: FontScale
  /** 保存字号档位的 localStorage 键，通常是 app.storage.key("font-scale")。 */
  storageKey?: string
  /** 受控字号档位；传入时由外部状态（如账号偏好）托管当前值。 */
  value?: FontScale
  /** 受控切换回调；与 value 配合使用。 */
  onChange?: (next: FontScale) => void
  children: ReactNode
}

/** 管理当前应用的排版字号档位，同步到 documentElement 并支持跨标签页联动。 */
export function FontScaleProvider({
  defaultFontScale = "default",
  storageKey,
  value,
  onChange,
  children,
}: FontScaleProviderProps): ReactNode {
  const controlled = value !== undefined
  const enabled = Boolean(storageKey || onChange)
  const [internal, setInternal] = useState<FontScale>(defaultFontScale)
  const fontScale = controlled ? value : internal

  // 客户端挂载后从 localStorage 恢复持久化的字号档位，并与首帧内联脚本保持一致。
  useEffect(() => {
    if (controlled) {
      applyFontScaleToDocument(value)
      return
    }
    const stored = readStoredFontScale(storageKey, defaultFontScale)
    setInternal(stored)
    applyFontScaleToDocument(stored)
  }, [controlled, value, storageKey, defaultFontScale])

  // 监听同源其他标签页对同一 storageKey 的修改，保持多标签字号一致。
  useEffect(() => {
    if (controlled || !storageKey || typeof window === "undefined") return
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return
      const next = isFontScale(event.newValue) ? event.newValue : defaultFontScale
      setInternal(next)
      applyFontScaleToDocument(next)
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [controlled, storageKey, defaultFontScale])

  const setFontScale = useCallback(
    (next: FontScale) => {
      if (!isFontScale(next)) return
      if (!controlled) {
        setInternal(next)
        writeStoredFontScale(storageKey, next)
        applyFontScaleToDocument(next)
      }
      onChange?.(next)
    },
    [controlled, storageKey, onChange],
  )

  const ctx = useMemo<FontScaleContextValue>(
    () => ({
      fontScale,
      scale: FONT_SCALE_FACTORS[fontScale],
      setFontScale,
      enabled,
    }),
    [fontScale, setFontScale, enabled],
  )

  return <FontScaleContext.Provider value={ctx}>{children}</FontScaleContext.Provider>
}

/** 读取当前排版字号档位、数值倍率与切换方法。 */
export function useFontScale(): FontScaleContextValue {
  return useContext(FontScaleContext)
}

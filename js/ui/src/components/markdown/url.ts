/** normalizeMarkdownUrl 校验并规范化链接地址，放行站内相对路径/锚点与 http/https/mailto/tel 及自定义协议，拦截危险协议。 */
export function normalizeMarkdownUrl(
  raw: string | undefined,
  extraSchemes: readonly string[] = [],
): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith("#") || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) {
    return trimmed
  }
  const allowed = new Set([
    "http",
    "https",
    "mailto",
    "tel",
    ...extraSchemes.map((s) => s.trim().toLowerCase()).filter(Boolean),
  ])
  try {
    const parsed = new URL(trimmed)
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase()
    if (!allowed.has(scheme)) return undefined
    return parsed.href
  } catch {
    return undefined
  }
}

/** isTrustedRelativeImageUrl 默认仅放行同源站内相对路径图片，屏蔽第三方外链追踪像素。 */
export function isTrustedRelativeImageUrl(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//")
}

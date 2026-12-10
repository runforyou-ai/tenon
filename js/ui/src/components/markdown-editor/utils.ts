export { normalizeMarkdownUrl } from "../markdown/url"

/** normalizeMarkdownOutput 规范化编辑器输出的 Markdown 文本，空文档返回空串，非空文档保留原有结构并去除末尾多余空行。 */
export function normalizeMarkdownOutput(raw: string): string {
  if (!raw) return ""
  const unified = raw.replace(/\r\n?/g, "\n").replace(/[\t \n]*$/, "")
  const stripped = unified.replace(/(?:&nbsp;|&#160;|\u00a0|\s)/g, "")
  if (stripped.length === 0) return ""
  return unified
}

/** isMarkdownEmpty 报告规范化后的 Markdown 文本是否为空。 */
export function isMarkdownEmpty(raw: string): boolean {
  return normalizeMarkdownOutput(raw).length === 0
}

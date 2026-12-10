// Markdown 富文本编辑器入口 @tenon/ui/markdown-editor：仅在需要编辑 Markdown 的前端安装对应可选 peer 依赖。

export type { ImageUploadResult } from "@mantine/tiptap"
export {
  createHeadlessMarkdownManager,
  createMarkdownExtensions,
  type MarkdownExtensionsOptions,
} from "./extensions"
export {
  MarkdownEditor,
  type MarkdownEditorHandle,
  type MarkdownEditorLabels,
  type MarkdownEditorMode,
  type MarkdownEditorProps,
} from "./markdown-editor"
export { isMarkdownEmpty, normalizeMarkdownOutput, normalizeMarkdownUrl } from "./utils"

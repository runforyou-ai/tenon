import {
  getTaskListExtension,
  getUploadImageExtension,
  type ImageUploadResult,
  Link as MantineLink,
} from "@mantine/tiptap"
import type { AnyExtension } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import BaseLink from "@tiptap/extension-link"
import { TaskItem, TaskList } from "@tiptap/extension-list"
import { TableKit } from "@tiptap/extension-table"
import { Placeholder } from "@tiptap/extensions/placeholder"
import { Markdown, MarkdownManager } from "@tiptap/markdown"
import StarterKit from "@tiptap/starter-kit"
import { normalizeMarkdownUrl } from "../markdown/url"

/** MarkdownExtensionsOptions 是 Markdown 编辑器扩展集合的配置项。 */
export interface MarkdownExtensionsOptions {
  /** 空编辑器时的占位提示文字，支持函数以在不重建扩展的情况下响应语言切换。 */
  placeholder?: string | (() => string)
  /** 额外放行的自定义链接协议列表（如 ["tg"]），http/https/mailto/tel 与站内相对路径默认允许。 */
  allowedSchemes?: readonly string[]
  /** 图片上传处理函数；提供后自动开启工具栏上传、拖拽与粘贴上传。 */
  onUploadImage?: (file: File) => Promise<string | ImageUploadResult>
  /** 图片上传失败回调。 */
  onUploadImageError?: (file: File, error: unknown) => void
}

function createSafeLinkExtension(baseLink: typeof BaseLink, allowedSchemes?: readonly string[]) {
  return baseLink
    .extend({
      parseMarkdown(token, helpers) {
        const children = helpers.parseInline(token.tokens || [])
        const safeUrl = normalizeMarkdownUrl(token.href, allowedSchemes)
        if (!safeUrl) {
          return children
        }
        return helpers.applyMark("link", children, {
          href: safeUrl,
          title: token.title || null,
        })
      },
    })
    .configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      HTMLAttributes: {
        rel: "noopener noreferrer",
        target: "_blank",
      },
      isAllowedUri: (url) => Boolean(normalizeMarkdownUrl(url, allowedSchemes)),
    })
}

function createSafeImageExtension(allowedSchemes?: readonly string[]) {
  return Image.extend({
    parseMarkdown(token, helpers) {
      const safeUrl = normalizeMarkdownUrl(token.href, allowedSchemes)
      if (!safeUrl) {
        return token.text ? [{ type: "text", text: token.text }] : []
      }
      return helpers.createNode("image", {
        src: safeUrl,
        title: token.title || null,
        alt: token.text || null,
      })
    },
  }).configure({
    allowBase64: false,
  })
}

function buildCoreMarkdownExtensions(
  linkExtension: AnyExtension,
  taskListExtension: AnyExtension,
  imageExtension: AnyExtension,
  placeholder?: string | (() => string),
): AnyExtension[] {
  const extensions: AnyExtension[] = [
    StarterKit.configure({
      link: false,
      underline: false,
      heading: { levels: [1, 2, 3, 4] },
    }),
    linkExtension,
    taskListExtension,
    TaskItem.configure({ nested: true }),
    TableKit.configure({
      table: { resizable: false },
    }),
    imageExtension,
    Markdown.configure({
      indentation: { style: "space", size: 2 },
      markedOptions: { gfm: true, breaks: false },
    }),
  ]
  if (placeholder !== undefined) {
    extensions.push(Placeholder.configure({ placeholder }))
  }
  return extensions
}

/** createMarkdownExtensions 创建包含 CommonMark + GFM、链接协议校验、表格、任务清单与图片上传的 Tiptap 扩展集合。 */
export function createMarkdownExtensions(options: MarkdownExtensionsOptions = {}): AnyExtension[] {
  const safeLink = createSafeLinkExtension(MantineLink, options.allowedSchemes)
  const safeImage = createSafeImageExtension(options.allowedSchemes)
  const imageExtension = options.onUploadImage
    ? getUploadImageExtension(safeImage, {
        onImageUpload: options.onUploadImage,
        onImageUploadError: options.onUploadImageError,
      })
    : safeImage

  return buildCoreMarkdownExtensions(safeLink, getTaskListExtension(TaskList), imageExtension, options.placeholder)
}

/**
 * createHeadlessMarkdownManager 创建无界面 Markdown 解析与序列化管理器，
 * 与浏览器编辑器共用同一套核心节点配置和 URL 协议白名单。
 */
export function createHeadlessMarkdownManager(
  options: Pick<MarkdownExtensionsOptions, "allowedSchemes"> = {},
): MarkdownManager {
  // 无界面环境仅使用底层 Tiptap Link 与 TaskList，与 Mantine 视图及样式解耦。
  const extensions = buildCoreMarkdownExtensions(
    createSafeLinkExtension(BaseLink, options.allowedSchemes),
    TaskList,
    createSafeImageExtension(options.allowedSchemes),
  )
  return new MarkdownManager({
    indentation: { style: "space", size: 2 },
    markedOptions: { gfm: true, breaks: false },
    extensions,
  })
}

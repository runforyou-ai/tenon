import { Box, Input, SegmentedControl, Text, Textarea } from "@mantine/core"
import { type ImageUploadResult, RichTextEditor, type RichTextEditorLabels } from "@mantine/tiptap"
import type { Editor } from "@tiptap/core"
import { useEditor, useEditorState } from "@tiptap/react"
import { BubbleMenu } from "@tiptap/react/menus"
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react"
import { useText } from "../../i18n/i18n"
import { createMarkdownExtensions } from "./extensions"
import { normalizeMarkdownOutput } from "./utils"

/** MarkdownEditorMode 是编辑器的工作模式：所见即所得可视化、Markdown 源码或只读预览。 */
export type MarkdownEditorMode = "visual" | "source" | "preview"

/** MarkdownEditorHandle 是暴露给调用方的命令式编辑器控制句柄。 */
export interface MarkdownEditorHandle {
  /** 聚焦当前激活模式下的编辑区域。 */
  focus: () => void
  /** 获取当前规范化后的 Markdown 源码。 */
  getMarkdown: () => string
  /** 替换编辑器内容并同步状态。 */
  setMarkdown: (markdown: string) => void
  /** 返回当前编辑模式。 */
  getMode: () => MarkdownEditorMode
  /** 切换编辑模式。 */
  setMode: (mode: MarkdownEditorMode) => void
}

/** MarkdownEditorLabels 是编辑器工具栏、模式切换与状态提示所需的本地化文案。 */
export interface MarkdownEditorLabels extends Partial<RichTextEditorLabels> {
  /** 可视化编辑模式标签。 */
  modeVisual: string
  /** Markdown 源码模式标签。 */
  modeSource: string
  /** 预览模式标签。 */
  modePreview: string
  /** 源码模式文本框占位提示。 */
  sourcePlaceholder: string
  /** 预览模式无内容时的空状态提示。 */
  previewEmpty: string
  /** 光标位于表格内时上下文操作条的前缀提示。 */
  tableBarLabel: string
}

/** MarkdownEditorProps 是 Markdown 富文本编辑器组件的配置项。 */
export interface MarkdownEditorProps {
  /** 受控 Markdown 源码值。 */
  value: string
  /** 内容变更回调，传出规范化后的 Markdown 字符串。 */
  onChange: (value: string) => void
  /** 可选覆盖的本地化文案，默认从框架内置文案自动读取。 */
  labels?: Partial<MarkdownEditorLabels>
  /** 表单字段标签。 */
  label?: ReactNode
  /** 表单字段说明文字。 */
  description?: ReactNode
  /** 是否显示必填星号。 */
  required?: boolean
  /** 表单校验错误提示，非空时同步高亮边框。 */
  error?: ReactNode
  /** 编辑器空内容占位提示。 */
  placeholder?: string
  /** 是否禁用编辑交互。 */
  disabled?: boolean
  /** 是否只读（隐藏编辑工具栏并禁止修改文档）。 */
  readOnly?: boolean
  /** 非受控初始模式，默认 "visual"。 */
  defaultMode?: MarkdownEditorMode
  /** 受控模式值。 */
  mode?: MarkdownEditorMode
  /** 模式变更回调。 */
  onModeChange?: (mode: MarkdownEditorMode) => void
  /** 是否允许切换到 Markdown 源码编辑态，默认 true。 */
  allowSourceMode?: boolean
  /** 可选预览渲染函数；提供后自动显示预览模式切换项。 */
  renderPreview?: (markdown: string) => ReactNode
  /** 图片上传处理函数；提供后自动启用工具栏传图、拖拽与粘贴上传。 */
  onUploadImage?: (file: File) => Promise<string | ImageUploadResult>
  /** 图片上传失败回调。 */
  onUploadImageError?: (file: File, error: unknown) => void
  /** 额外放行的自定义链接协议列表（如 ["tg"]）。 */
  allowedSchemes?: readonly string[]
  /** 是否吸顶固定工具栏，默认 true。 */
  stickyToolbar?: boolean
  /** 吸顶工具栏距离视口顶部的偏移量，默认 0。 */
  stickyOffset?: number | string
  /** 编辑区域最小高度，数字按 px 处理，默认 320。 */
  minHeight?: number | string
  /** 编辑区域最大高度，超出后在内部纵向滚动；不传则自适应内容高度。 */
  maxHeight?: number | string
  /** 选中正文时是否展示轻量悬浮格式化菜单，默认 true。 */
  withBubbleMenu?: boolean
  /** 附加外层容器类名。 */
  className?: string
  /** 命令式控制句柄引用。 */
  editorRef?: RefObject<MarkdownEditorHandle | null>
}

function toCssSize(value: number | string): string {
  return typeof value === "number" ? `${value}px` : value
}

/** shouldShowBubbleMenu 决定选中正文时是否展示悬浮格式化菜单；保持模块级稳定引用，防止 Tiptap BubbleMenu 在事务重渲染时重复派发 updateOptions。 */
function shouldShowBubbleMenu({ editor: current, from, to }: { editor: Editor; from: number; to: number }): boolean {
  return !current.isDestroyed && from !== to && !current.isActive("codeBlock") && !current.isActive("image")
}

/** hasPendingImageUpload 检查文档中是否仍存在尚未落地的上传占位图片，避免临时 blob 地址写入受控源码。 */
function hasPendingImageUpload(editor: Editor): boolean {
  let pending = false
  editor.state.doc.descendants((node) => {
    if (pending) return false
    if (
      node.type.name === "image" &&
      (node.attrs.uploading || node.attrs.uploadError || Boolean(node.attrs.uploadId))
    ) {
      pending = true
      return false
    }
    return true
  })
  return pending
}

/** useDefaultMarkdownEditorLabels 从框架内置文案目录构造默认编辑器本地化文案。 */
function useDefaultMarkdownEditorLabels(): MarkdownEditorLabels {
  const t = useText()
  return useMemo(
    () => ({
      modeVisual: t("tenon.markdown_editor.mode_visual"),
      modeSource: t("tenon.markdown_editor.mode_source"),
      modePreview: t("tenon.markdown_editor.mode_preview"),
      sourcePlaceholder: t("tenon.markdown_editor.source_placeholder"),
      previewEmpty: t("tenon.markdown_editor.preview_empty"),
      tableBarLabel: t("tenon.markdown_editor.table_bar_label"),
      undoControlLabel: t("tenon.markdown_editor.undo"),
      redoControlLabel: t("tenon.markdown_editor.redo"),
      h1ControlLabel: t("tenon.markdown_editor.h1"),
      h2ControlLabel: t("tenon.markdown_editor.h2"),
      h3ControlLabel: t("tenon.markdown_editor.h3"),
      h4ControlLabel: t("tenon.markdown_editor.h4"),
      boldControlLabel: t("tenon.markdown_editor.bold"),
      italicControlLabel: t("tenon.markdown_editor.italic"),
      strikeControlLabel: t("tenon.markdown_editor.strike"),
      codeControlLabel: t("tenon.markdown_editor.code"),
      clearFormattingControlLabel: t("tenon.markdown_editor.clear_formatting"),
      bulletListControlLabel: t("tenon.markdown_editor.bullet_list"),
      orderedListControlLabel: t("tenon.markdown_editor.ordered_list"),
      tasksControlLabel: t("tenon.markdown_editor.task_list"),
      blockquoteControlLabel: t("tenon.markdown_editor.blockquote"),
      codeBlockControlLabel: t("tenon.markdown_editor.code_block"),
      hrControlLabel: t("tenon.markdown_editor.hr"),
      linkControlLabel: t("tenon.markdown_editor.link"),
      unlinkControlLabel: t("tenon.markdown_editor.unlink"),
      linkEditorInputLabel: t("tenon.markdown_editor.link_input_label"),
      linkEditorInputPlaceholder: t("tenon.markdown_editor.link_input_placeholder"),
      linkEditorExternalLink: t("tenon.markdown_editor.link_external"),
      linkEditorInternalLink: t("tenon.markdown_editor.link_internal"),
      linkEditorSave: t("tenon.markdown_editor.link_save"),
      imageUploadControlLabel: t("tenon.markdown_editor.image_upload"),
      tableInsertControlLabel: t("tenon.markdown_editor.table_insert"),
      tableInsertLabel: (columns, rows) => t("tenon.markdown_editor.table_insert_size", { columns, rows }),
      tableDeleteControlLabel: t("tenon.markdown_editor.table_delete"),
      tableRowBeforeControlLabel: t("tenon.markdown_editor.table_row_before"),
      tableRowAfterControlLabel: t("tenon.markdown_editor.table_row_after"),
      tableRowDeleteControlLabel: t("tenon.markdown_editor.table_row_delete"),
      tableColumnBeforeControlLabel: t("tenon.markdown_editor.table_col_before"),
      tableColumnAfterControlLabel: t("tenon.markdown_editor.table_col_after"),
      tableColumnDeleteControlLabel: t("tenon.markdown_editor.table_col_delete"),
      tableToggleHeaderRowControlLabel: t("tenon.markdown_editor.table_toggle_header_row"),
    }),
    [t],
  )
}

/**
 * MarkdownEditor 是基于 @mantine/tiptap 与 Tiptap v3 官方 Markdown 扩展封装的受控富文本编辑器，
 * 支持 CommonMark + GFM 双向解析序列化、表格与任务清单、安全链接与图片上传，以及可视化/源码/预览切换。
 */
export function MarkdownEditor({
  value,
  onChange,
  labels: labelOverrides,
  label,
  description,
  required,
  error,
  placeholder,
  disabled = false,
  readOnly = false,
  defaultMode = "visual",
  mode: controlledMode,
  onModeChange,
  allowSourceMode = true,
  renderPreview,
  onUploadImage,
  onUploadImageError,
  allowedSchemes,
  stickyToolbar = true,
  stickyOffset = 0,
  minHeight = 320,
  maxHeight,
  withBubbleMenu = true,
  className,
  editorRef,
}: MarkdownEditorProps): ReactNode {
  const defaultLabels = useDefaultMarkdownEditorLabels()
  const labels = useMemo<MarkdownEditorLabels>(
    () => (labelOverrides ? { ...defaultLabels, ...labelOverrides } : defaultLabels),
    [defaultLabels, labelOverrides],
  )

  const [uncontrolledMode, setUncontrolledMode] = useState<MarkdownEditorMode>(defaultMode)
  const rawMode = controlledMode ?? uncontrolledMode
  const effectiveMode: MarkdownEditorMode =
    (rawMode === "source" && (!allowSourceMode || readOnly)) || (rawMode === "preview" && !renderPreview)
      ? "visual"
      : rawMode

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const valueRef = useRef(value)
  valueRef.current = value
  const placeholderRef = useRef(placeholder)
  placeholderRef.current = placeholder
  const onUploadImageRef = useRef(onUploadImage)
  onUploadImageRef.current = onUploadImage
  const onUploadImageErrorRef = useRef(onUploadImageError)
  onUploadImageErrorRef.current = onUploadImageError
  const allowedSchemesRef = useRef(allowedSchemes)
  allowedSchemesRef.current = allowedSchemes

  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const lastEmittedRef = useRef(normalizeMarkdownOutput(value))
  const effectiveModeRef = useRef(effectiveMode)
  effectiveModeRef.current = effectiveMode

  const hasImageUpload = Boolean(onUploadImage)
  const allowedSchemesKey = allowedSchemes?.join("\0") ?? ""

  const handleUploadImage = useCallback((file: File) => {
    const upload = onUploadImageRef.current
    if (!upload) {
      return Promise.reject(new Error("Image upload handler is not configured"))
    }
    return upload(file)
  }, [])

  const handleUploadImageError = useCallback((file: File, err: unknown) => {
    onUploadImageErrorRef.current?.(file, err)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: allowedSchemesKey 是 allowedSchemes 的内容键，用于按值触发扩展重建
  const extensions = useMemo(
    () =>
      createMarkdownExtensions({
        placeholder: () => placeholderRef.current ?? "",
        allowedSchemes: allowedSchemesRef.current,
        onUploadImage: hasImageUpload ? handleUploadImage : undefined,
        onUploadImageError: hasImageUpload ? handleUploadImageError : undefined,
      }),
    [allowedSchemesKey, handleUploadImage, handleUploadImageError, hasImageUpload],
  )

  const editor = useEditor(
    {
      extensions,
      content: value,
      contentType: "markdown",
      editable: !disabled && !readOnly,
      immediatelyRender: false,
      shouldRerenderOnTransaction: true,
      onUpdate: ({ editor: current }) => {
        if (hasPendingImageUpload(current)) return
        const next = normalizeMarkdownOutput(current.getMarkdown())
        if (next === lastEmittedRef.current) return
        lastEmittedRef.current = next
        onChangeRef.current(next)
      },
    },
    [extensions],
  )

  // 同步外部 disabled / readOnly 状态到 Tiptap 可编辑状态。
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setEditable(!disabled && !readOnly, false)
  }, [disabled, editor, readOnly])

  // 当外部受控 value 发生变化（如重置表单、切换文章）或切换回可视化态时，将源码同步进 ProseMirror 文档。
  useEffect(() => {
    if (!editor || editor.isDestroyed || effectiveMode !== "visual") return
    const normalized = normalizeMarkdownOutput(value)
    if (normalized === lastEmittedRef.current) return
    lastEmittedRef.current = normalized
    editor.commands.setContent(value, { emitUpdate: false, contentType: "markdown" })
  }, [effectiveMode, editor, value])

  const setMode = useCallback(
    (next: MarkdownEditorMode) => {
      if (next === effectiveModeRef.current) return
      if (next === "visual" && editor && !editor.isDestroyed) {
        const normalized = normalizeMarkdownOutput(valueRef.current)
        lastEmittedRef.current = normalized
        editor.commands.setContent(valueRef.current, { emitUpdate: false, contentType: "markdown" })
      }
      if (controlledMode === undefined) {
        setUncontrolledMode(next)
      }
      onModeChange?.(next)
    },
    [controlledMode, editor, onModeChange],
  )

  useImperativeHandle(
    editorRef,
    () => ({
      focus: () => {
        if (effectiveModeRef.current === "source") {
          sourceRef.current?.focus()
          return
        }
        if (editor && !editor.isDestroyed) {
          editor.commands.focus()
        }
      },
      getMarkdown: () => {
        if (effectiveModeRef.current === "visual" && editor && !editor.isDestroyed) {
          return normalizeMarkdownOutput(editor.getMarkdown())
        }
        return normalizeMarkdownOutput(valueRef.current)
      },
      setMarkdown: (markdown: string) => {
        const normalized = normalizeMarkdownOutput(markdown)
        lastEmittedRef.current = normalized
        if (editor && !editor.isDestroyed) {
          editor.commands.setContent(markdown, { emitUpdate: false, contentType: "markdown" })
        }
        onChangeRef.current(normalized)
      },
      getMode: () => effectiveModeRef.current,
      setMode,
    }),
    [editor, setMode],
  )

  const inTable =
    useEditorState({
      editor,
      selector: (ctx) => Boolean(ctx.editor && !ctx.editor.isDestroyed && ctx.editor.isActive("table")),
    }) ?? false

  const modeOptions = useMemo(() => {
    const options: { value: MarkdownEditorMode; label: string }[] = [{ value: "visual", label: labels.modeVisual }]
    if (allowSourceMode && !readOnly) {
      options.push({ value: "source", label: labels.modeSource })
    }
    if (renderPreview) {
      options.push({ value: "preview", label: labels.modePreview })
    }
    return options
  }, [allowSourceMode, labels.modePreview, labels.modeSource, labels.modeVisual, readOnly, renderPreview])

  const hasModeSwitch = modeOptions.length > 1
  const canEditVisual = effectiveMode === "visual" && !readOnly

  const sizeVars = useMemo(
    () =>
      ({
        "--tn-md-editor-min-height": toCssSize(minHeight),
        ...(maxHeight !== undefined ? { "--tn-md-editor-max-height": toCssSize(maxHeight) } : {}),
      }) as CSSProperties,
    [maxHeight, minHeight],
  )

  const modeSwitcher = hasModeSwitch ? (
    <SegmentedControl
      size="xs"
      value={effectiveMode}
      onChange={(val) => setMode(val as MarkdownEditorMode)}
      data={modeOptions}
      disabled={disabled}
      className="tn-md-editor-mode-switch"
    />
  ) : null

  return (
    <Input.Wrapper
      label={label}
      description={description}
      required={required}
      error={error}
      className={className ? `tn-md-editor-wrapper ${className}` : "tn-md-editor-wrapper"}
    >
      <Box
        className="tn-md-editor-frame"
        data-error={error ? true : undefined}
        data-disabled={disabled || undefined}
        style={sizeVars}
      >
        <RichTextEditor
          editor={editor}
          variant="subtle"
          withTypographyStyles={false}
          withCodeHighlightStyles={false}
          labels={labels}
          onImageUpload={hasImageUpload ? handleUploadImage : undefined}
          onImageUploadError={hasImageUpload ? handleUploadImageError : undefined}
          classNames={{
            root: "tn-md-editor-root",
            toolbar: "tn-md-editor-toolbar",
            content: "tn-md-editor-content",
          }}
        >
          {!readOnly ? (
            <RichTextEditor.Toolbar sticky={stickyToolbar} stickyOffset={stickyOffset}>
              {canEditVisual && (
                <>
                  <RichTextEditor.ControlsGroup>
                    <RichTextEditor.Undo />
                    <RichTextEditor.Redo />
                  </RichTextEditor.ControlsGroup>

                  <RichTextEditor.ControlsGroup>
                    <RichTextEditor.H1 />
                    <RichTextEditor.H2 />
                    <RichTextEditor.H3 />
                    <RichTextEditor.H4 />
                  </RichTextEditor.ControlsGroup>

                  <RichTextEditor.ControlsGroup>
                    <RichTextEditor.Bold />
                    <RichTextEditor.Italic />
                    <RichTextEditor.Strikethrough />
                    <RichTextEditor.Code />
                    <RichTextEditor.ClearFormatting />
                  </RichTextEditor.ControlsGroup>

                  <RichTextEditor.ControlsGroup>
                    <RichTextEditor.BulletList />
                    <RichTextEditor.OrderedList />
                    <RichTextEditor.TaskList />
                    <RichTextEditor.Blockquote />
                    <RichTextEditor.CodeBlock />
                    <RichTextEditor.Hr />
                  </RichTextEditor.ControlsGroup>

                  <RichTextEditor.ControlsGroup>
                    <RichTextEditor.Link />
                    <RichTextEditor.Unlink />
                    {hasImageUpload && <RichTextEditor.ImageUpload />}
                    <RichTextEditor.TableInsert />
                  </RichTextEditor.ControlsGroup>
                </>
              )}
              {modeSwitcher}
            </RichTextEditor.Toolbar>
          ) : (
            hasModeSwitch && <Box className="tn-md-editor-header-bar">{modeSwitcher}</Box>
          )}

          {canEditVisual && inTable && (
            <Box className="tn-md-editor-table-bar">
              <Text component="span" className="tn-md-editor-table-bar-label">
                {labels.tableBarLabel}
              </Text>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.TableRowBefore />
                <RichTextEditor.TableRowAfter />
                <RichTextEditor.TableRowDelete />
              </RichTextEditor.ControlsGroup>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.TableColumnBefore />
                <RichTextEditor.TableColumnAfter />
                <RichTextEditor.TableColumnDelete />
              </RichTextEditor.ControlsGroup>
              <RichTextEditor.ControlsGroup>
                <RichTextEditor.TableToggleHeaderRow />
                <RichTextEditor.TableDelete />
              </RichTextEditor.ControlsGroup>
            </Box>
          )}

          {effectiveMode === "visual" && (
            <>
              {withBubbleMenu && !readOnly && !disabled && editor && (
                <BubbleMenu editor={editor} shouldShow={shouldShowBubbleMenu}>
                  <Box className="tn-md-editor-bubble-menu">
                    <RichTextEditor.ControlsGroup>
                      <RichTextEditor.Bold />
                      <RichTextEditor.Italic />
                      <RichTextEditor.Strikethrough />
                      <RichTextEditor.Code />
                      <RichTextEditor.Link />
                      <RichTextEditor.Unlink />
                    </RichTextEditor.ControlsGroup>
                  </Box>
                </BubbleMenu>
              )}
              <RichTextEditor.Content />
            </>
          )}

          {effectiveMode === "source" && (
            <Box className="tn-md-editor-source-wrap">
              <Textarea
                ref={sourceRef}
                variant="unstyled"
                autosize
                value={value}
                onChange={(e) => {
                  const next = e.currentTarget.value
                  lastEmittedRef.current = normalizeMarkdownOutput(next)
                  onChange(next)
                }}
                placeholder={labels.sourcePlaceholder}
                disabled={disabled}
                readOnly={readOnly}
                classNames={{ input: "tn-md-editor-source-input" }}
                aria-label={labels.modeSource}
              />
            </Box>
          )}

          {effectiveMode === "preview" && renderPreview && (
            <Box className="tn-md-editor-preview-pane">
              {value.trim() ? (
                renderPreview(value)
              ) : (
                <Text size="sm" c="dimmed">
                  {labels.previewEmpty}
                </Text>
              )}
            </Box>
          )}
        </RichTextEditor>
      </Box>
    </Input.Wrapper>
  )
}

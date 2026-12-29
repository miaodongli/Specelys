import { useEffect, useState } from 'react'
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Mathematics } from '@tiptap/extension-mathematics'
import {
  ArrowCounterClockwise,
  ArrowClockwise,
  TextB,
  TextItalic,
  TextHOne,
  TextHTwo,
  ListBullets,
  ListNumbers,
  Quotes,
  Table,
  Function as Formula,
  RowsPlusBottom,
  ColumnsPlusRight,
  Trash,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import 'katex/dist/katex.min.css'
import './editor.css'

type MathEdit = { latex: string; pos?: number; block?: boolean }
export default function NoteEditor({
  body,
  change,
  locked,
}: {
  body: JSONContent
  change: (body: JSONContent) => void
  locked: boolean
}) {
  const [formula, math] = useState<MathEdit>()
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false }),
      TableKit.configure({ table: { resizable: false } }),
      Mathematics.configure({
        katexOptions: { throwOnError: false, trust: false, maxExpand: 200, maxSize: 25 },
        inlineOptions: { onClick: (node, pos) => math({ pos, latex: node.attrs.latex }) },
        blockOptions: {
          onClick: (node, pos) => math({ pos, latex: node.attrs.latex, block: true }),
        },
      }),
    ],
    content: body,
    injectCSS: false,
    editable: !locked,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': '笔记正文',
        'aria-multiline': 'true',
        spellcheck: 'false',
      },
      handleDrop: (_view, event) => !!event.dataTransfer?.files.length,
      handlePaste: (_view, event) => !!event.clipboardData?.files.length,
    },
    onUpdate: ({ editor }) => change(editor.getJSON()),
  })
  useEffect(() => {
    editor?.setEditable(!locked, false)
  }, [editor, locked])
  if (!editor) return null
  const action = (title: string, icon: React.ReactNode, fn: () => void, pressed?: boolean) => (
    <button
      type="button"
      className="icon"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={fn}
    >
      {icon}
    </button>
  )
  const chain = () => editor.chain().focus()
  return (
    <div className="note-editor">
      {!locked && (
        <div className="note-tools" role="toolbar" aria-label="笔记格式">
          {action('撤销编辑', <ArrowCounterClockwise />, () => chain().undo().run())}
          {action('重做', <ArrowClockwise />, () => chain().redo().run())}
          <i />
          {action(
            '一级标题',
            <TextHOne />,
            () => chain().toggleHeading({ level: 1 }).run(),
            editor.isActive('heading', { level: 1 }),
          )}
          {action(
            '二级标题',
            <TextHTwo />,
            () => chain().toggleHeading({ level: 2 }).run(),
            editor.isActive('heading', { level: 2 }),
          )}
          {action('粗体', <TextB />, () => chain().toggleBold().run(), editor.isActive('bold'))}
          {action(
            '斜体',
            <TextItalic />,
            () => chain().toggleItalic().run(),
            editor.isActive('italic'),
          )}
          {action(
            '引用段落',
            <Quotes />,
            () => chain().toggleBlockquote().run(),
            editor.isActive('blockquote'),
          )}
          <i />
          {action(
            '无序列表',
            <ListBullets />,
            () => chain().toggleBulletList().run(),
            editor.isActive('bulletList'),
          )}
          {action(
            '有序列表',
            <ListNumbers />,
            () => chain().toggleOrderedList().run(),
            editor.isActive('orderedList'),
          )}
          {action('插入表格', <Table />, () =>
            chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
          )}
          {action('插入公式', <Formula />, () => math({ latex: '' }))}
          {editor.isActive('table') && (
            <>
              <i />
              {action('下方插行', <RowsPlusBottom />, () => chain().addRowAfter().run())}
              {action('右侧插列', <ColumnsPlusRight />, () => chain().addColumnAfter().run())}
              {action('删除表格', <Trash />, () => chain().deleteTable().run())}
            </>
          )}
        </div>
      )}
      <EditorContent editor={editor} />
      {formula && !locked && (
        <Dialog title="数学公式" close={() => math(undefined)}>
          <form
            className="study-form"
            onSubmit={(e) => {
              e.preventDefault()
              const { pos, block } = formula
              const latex = formula.latex.trim()
              if (!latex) return
              if (pos !== undefined) {
                if (block) chain().updateBlockMath({ pos, latex }).run()
                else chain().updateInlineMath({ pos, latex }).run()
              } else if (block) chain().insertBlockMath({ latex }).run()
              else chain().insertInlineMath({ latex }).run()
              math(undefined)
            }}
          >
            <label>
              LaTeX 公式
              <input
                autoFocus
                required
                maxLength={2000}
                value={formula.latex}
                onChange={(e) => math({ ...formula, latex: e.target.value })}
              />
            </label>
            {formula.pos === undefined && (
              <label className="study-check">
                <input
                  type="checkbox"
                  checked={!!formula.block}
                  onChange={(e) => math({ ...formula, block: e.target.checked })}
                />
                单独成行
              </label>
            )}
            <button className="primary">确定</button>
          </form>
        </Dialog>
      )}
    </div>
  )
}

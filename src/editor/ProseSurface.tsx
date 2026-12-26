import { EditorContent, useEditorState, type Editor } from '@tiptap/react'
import { LinkPassage } from '../decks/LinkPassage'
import type { requestStoryApi } from '../library/api'
import { quietClass } from '../ui'
import type { EditorCopy } from './copy'
import { useContinuation, type ContinuationConfig } from './ContinuationReview'
import { headingLevels } from './prose'

export function RenameIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none"
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="m11.5 5.5 3 3M4 16l.7-3.5L13 4.2a2.1 2.1 0 0 1 2.9 2.9l-8.3 8.3L4 16Z" />
    </svg>
  )
}

export function ProseSurface({ editor, text, locked, readOnly, continuation, request }: {
  continuation?: ContinuationConfig
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  editor: Editor; text: EditorCopy; locked: boolean; readOnly: boolean
}) {
  const { toggle, review } = useContinuation(editor, continuation, locked || readOnly)
  const flags = useEditorState({
    editor,
    selector: ({ editor: instance }) => ({
      empty: instance.isEmpty,
      bold: instance.isActive('bold'),
      italic: instance.isActive('italic'),
      underline: instance.isActive('underline'),
      strike: instance.isActive('strike'),
      headings: headingLevels.map((level) => instance.isActive('heading', { level })),
    }),
  })

  const formats = [
    { label: text.bold, char: 'B', style: 'font-bold', active: flags.bold, toggle: () => editor.chain().focus().toggleBold().run() },
    { label: text.italic, char: 'I', style: 'italic', active: flags.italic, toggle: () => editor.chain().focus().toggleItalic().run() },
    { label: text.underline, char: 'U', style: 'underline underline-offset-3', active: flags.underline, toggle: () => editor.chain().focus().toggleUnderline().run() },
    { label: text.strike, char: 'S', style: 'line-through', active: flags.strike, toggle: () => editor.chain().focus().toggleStrike().run() },
  ]
  const formatClass = `${quietClass} aria-pressed:bg-raised aria-pressed:text-ink aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-muted`

  return (
    <>
      {!readOnly && <div role="group" aria-label={text.format} className="writing-format">
        {formats.map(({ label, char, style, active, toggle }) => (
          <button key={char} type="button" className={`${formatClass} font-serif ${style}`}
            aria-label={label} title={label} aria-pressed={active} disabled={locked}
            onMouseDown={(event) => event.preventDefault()} onClick={toggle}>{char}</button>
        ))}
        <div aria-hidden="true" className="writing-format-rule" />
        {headingLevels.map((level, index) => (
          <button key={level} type="button" className={`${formatClass} text-sm`}
            aria-label={text.heading(level)} title={text.heading(level)} aria-pressed={flags.headings[index]} disabled={locked}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleHeading({ level }).run()}>
            H{level}
          </button>
        ))}
        {toggle}
        {continuation && <LinkPassage
          key={JSON.stringify([continuation.userId, continuation.sessionId, continuation.storyId, continuation.sync.chapterId])}
          editor={editor} config={continuation} request={request} locked={locked} />}
      </div>}
      {review}
      <div className="writing-body">
        {flags.empty && <p aria-hidden={!readOnly || undefined} className="writing-placeholder">
          {readOnly ? text.readOnlyEmpty : text.startWriting}
        </p>}
        <EditorContent editor={editor} />
      </div>
    </>
  )
}

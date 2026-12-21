import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { normalizeTitle, STORY_TITLE_LIMIT } from '../../shared/contracts'
import type { LibraryCopy } from '../library/copy'
import { buttonClass, detailClass, quietClass } from '../ui'
import type { EditorCopy } from './copy'

export function EditorDialog({ title, body, locked, onClose, children }: {
  title: string
  body?: string
  locked: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const bodyId = useId()
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    const initial = element.querySelector<HTMLElement>('[data-initial-focus], input')
    initial?.focus()
    if (initial instanceof HTMLInputElement) initial.select()
    return () => element.close()
  }, [])
  return (
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={body ? bodyId : undefined}
      className="m-auto max-h-[calc(100dvh-2.5rem)] w-[calc(100%-2.5rem)] max-w-md overflow-auto rounded-lg border border-hairline bg-surface p-6 text-ink shadow-[0_12px_32px_#1c19171f] backdrop:bg-ink/30"
      onCancel={(event) => { event.preventDefault(); if (!locked) onClose() }}>
      <h2 id={titleId} className="font-serif text-2xl leading-heading tracking-heading">{title}</h2>
      {body && <p id={bodyId} className={`mt-3 ${detailClass}`}>{body}</p>}
      {children}
    </dialog>
  )
}

export function RenameDialog({ kind, currentTitle, text, library, locked, onClose, onSubmit }: {
  kind: 'chapter' | 'volume'
  currentTitle: string
  text: EditorCopy
  library: LibraryCopy
  locked: boolean
  onClose: () => void
  onSubmit: (title: string) => Promise<boolean>
}) {
  const [value, setValue] = useState(currentTitle)
  const [error, setError] = useState<'validation' | 'network'>()
  const input = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const errorId = useId()
  return (
    <EditorDialog title={kind === 'chapter' ? text.renameChapter : text.renameVolume} locked={locked} onClose={onClose}>
      <form className="mt-5" onSubmit={async (event) => {
        event.preventDefault()
        if (locked) return
        const title = normalizeTitle(value)
        if (!title) {
          setError('validation')
          input.current?.focus()
          return
        }
        setError(undefined)
        if (!await onSubmit(title)) setError('network')
      }}>
        <label htmlFor={fieldId} className="block text-sm font-semibold">
          {kind === 'chapter' ? text.chapterTitle : text.volumeTitle}
        </label>
        <input ref={input} id={fieldId} value={value} readOnly={locked} dir="auto"
          aria-invalid={error === 'validation' || undefined} aria-describedby={error === 'validation' ? errorId : undefined}
          className="mt-2 min-h-tap w-full rounded-md border border-muted bg-surface px-3"
          onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
        {error && <p id={errorId} role="alert" className={`mt-3 ${detailClass}`}>
          {error === 'validation' ? library.titleHelp(STORY_TITLE_LIMIT) : text.renameError}
        </p>}
        <p role="status" className="sr-only">{locked ? text.saving : ''}</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button type="button" className={`${quietClass} px-3 text-sm`} disabled={locked} onClick={onClose}>
            {library.cancel}
          </button>
          <button type="submit" className={buttonClass} disabled={locked}>
            {locked ? text.saving : kind === 'chapter' ? text.updateTitle : text.save}
          </button>
        </div>
      </form>
    </EditorDialog>
  )
}

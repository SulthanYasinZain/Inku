import { useEffect, useRef, useState, type FormEvent } from 'react'
import { STORY_TITLE_LIMIT, type StoryMetadata, type StorySummary } from '../../shared/contracts'
import { buttonClass, detailClass, quietClass } from '../ui'
import { requestStoryApi, storiesApi, StoryApiError } from './api'
import type { LibraryCopy } from './copy'

export type StoryAction = { kind: 'rename' | 'delete'; story: StorySummary }

export function StoryDialog({ action, text, onUnauthorized, onDismiss, onSaved }: {
  action: StoryAction
  text: LibraryCopy
  onUnauthorized: () => void
  onDismiss: () => void
  onSaved: (story: StoryMetadata | null) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialFocus = useRef<HTMLElement>(null)
  const [title, setTitle] = useState(action.story.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'validation' | 'missing' | 'network'>()
  const rename = action.kind === 'rename'

  useEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    initialFocus.current?.focus()
    if (initialFocus.current instanceof HTMLInputElement) initialFocus.current.select()
    return () => dialog.close()
  }, [])

  function dismiss() {
    dialogRef.current?.close()
    onDismiss()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const trimmed = title.trim()
    if (rename && (!trimmed || Array.from(trimmed).length > STORY_TITLE_LIMIT)) {
      setError('validation')
      initialFocus.current?.focus()
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const path = storiesApi(action.story.id)
      let updated = null
      if (rename) {
        const { story } = await requestStoryApi<{ story: StoryMetadata }>(path, onUnauthorized, {
          method: 'PATCH', title: trimmed,
        })
        updated = story
      } else {
        await requestStoryApi<void>(path, onUnauthorized, { method: 'DELETE' })
      }
      dialogRef.current?.close()
      onSaved(updated)
    } catch (err) {
      const code = err instanceof StoryApiError ? err.code : undefined
      setError(code === 'VALIDATION' ? 'validation' : code === 'NOT_FOUND' ? 'missing' : 'network')
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="story-dialog-heading"
      aria-describedby={rename ? undefined : 'story-delete-warning'}
      onCancel={(event) => { event.preventDefault(); if (!busy) dismiss() }}
      className="m-auto max-h-[calc(100dvh-2.5rem)] w-[calc(100%-2.5rem)] max-w-md overflow-auto rounded-lg border border-hairline bg-surface p-6 text-ink shadow-[0_12px_32px_#1c19171f] backdrop:bg-ink/30"
    >
      <form onSubmit={submit}>
        <h2 id="story-dialog-heading" className="font-serif text-2xl leading-heading tracking-heading">
          {rename ? text.renameHeading : text.deleteHeading}
        </h2>
        {rename ? (
          <div className="mt-5">
            <label className="block text-sm font-semibold" htmlFor="story-title">{text.title}</label>
            <input
              ref={(element) => { initialFocus.current = element }}
              id="story-title"
              className="mt-2 min-h-tap w-full rounded-md border border-muted bg-surface px-3"
              value={title}
              readOnly={busy}
              aria-invalid={error === 'validation' || undefined}
              aria-describedby={error ? 'story-action-error' : undefined}
              onChange={(event) => { setTitle(event.target.value); setError(undefined) }}
            />
          </div>
        ) : (
          <>
            <p className="mt-3 wrap-anywhere font-semibold"><bdi>{action.story.title}</bdi></p>
            <p id="story-delete-warning" className={`mt-2 ${detailClass}`}>{text.deleteWarning}</p>
          </>
        )}
        {error && <p id="story-action-error" role="alert" className={`mt-3 ${detailClass}`}>
          {error === 'validation' ? text.titleHelp(STORY_TITLE_LIMIT)
            : error === 'missing' ? text.unavailable : rename ? text.renameError : text.deleteError}
        </p>}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            ref={rename ? undefined : (element) => { initialFocus.current = element }}
            type="button"
            className={`${quietClass} px-4 text-sm`}
            onClick={dismiss}
            disabled={busy}
          >{text.cancel}</button>
          <button type="submit" className={buttonClass} disabled={busy}>
            {rename ? (busy ? text.savingName : text.saveName) : (busy ? text.deleting : text.confirmDelete)}
          </button>
        </div>
      </form>
    </dialog>
  )
}

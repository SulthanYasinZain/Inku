import { useEffect, useRef, useState, type FormEvent } from 'react'
import { STORY_COVER_COLORS, STORY_TITLE_LIMIT, type StoryMetadata, type StorySummary } from '../../shared/contracts'
import { ExportActions, exportCopy } from '../editor/ExportActions'
import type { Language } from '../i18n'
import { buttonClass, detailClass, quietClass } from '../ui'
import { requestStoryApi, storiesApi, StoryApiError } from './api'
import { coverColorNames, type LibraryCopy } from './copy'

type StoryAction = 'actions' | 'rename' | 'cover' | 'delete' | 'export'

export function StoryDialog({ story, text, language, userId, onUnauthorized, onDismiss, onSaved }: {
  story: StorySummary
  text: LibraryCopy
  language: Language
  userId: string
  onUnauthorized: () => void
  onDismiss: () => void
  onSaved: (story: StoryMetadata | null) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialFocus = useRef<HTMLElement>(null)
  const [action, setAction] = useState<StoryAction>('actions')
  const [title, setTitle] = useState(story.title)
  const [coverColor, setCoverColor] = useState(story.coverColor)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'validation' | 'missing' | 'network'>()
  const editing = action === 'rename' || action === 'cover'
  const exportText = exportCopy[language]
  const heading = {
    actions: text.storyActions, rename: text.renameHeading, cover: text.changeCover, delete: text.deleteHeading,
    export: exportText.heading,
  }[action]

  useEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  useEffect(() => {
    initialFocus.current?.focus()
    if (initialFocus.current instanceof HTMLInputElement) initialFocus.current.select()
  }, [action])

  function dismiss() {
    dialogRef.current?.close()
    onDismiss()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || action === 'actions' || action === 'export') return
    const trimmed = title.trim()
    if (editing && (!trimmed || Array.from(trimmed).length > STORY_TITLE_LIMIT)) {
      setError('validation')
      initialFocus.current?.focus()
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const path = storiesApi(story.id)
      let updated = null
      if (editing) {
        const body = action === 'cover'
          ? { title: trimmed === story.title ? undefined : trimmed, coverColor }
          : { title: trimmed }
        const { story: savedStory } = await requestStoryApi<{ story: StoryMetadata }>(path, onUnauthorized, {
          method: 'PATCH', body,
        })
        updated = savedStory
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
      aria-describedby={action === 'delete' ? 'story-delete-warning' : action === 'actions' ? 'story-actions-title'
        : action === 'export' ? 'story-export-description' : undefined}
      onCancel={(event) => { event.preventDefault(); if (!busy) dismiss() }}
      className="m-auto max-h-[calc(100dvh-2.5rem)] w-[calc(100%-2.5rem)] max-w-md overflow-auto rounded-lg border border-hairline bg-surface p-6 text-ink shadow-[0_12px_32px_#1c19171f] backdrop:bg-ink/30"
    >
      <form onSubmit={submit}>
        <h2 id="story-dialog-heading" className="font-serif text-2xl leading-heading tracking-heading">
          {heading}
        </h2>
        {action === 'actions' && (
          <>
            <p id="story-actions-title" className={`mt-2 wrap-anywhere ${detailClass}`}><bdi>{story.title}</bdi></p>
            <div className="mt-5 grid gap-1 border-t border-hairline pt-2">
              <button ref={(element) => { initialFocus.current = element }} type="button"
                className={`${quietClass} justify-start px-3 text-sm`}
                onClick={() => setAction('rename')}>{text.rename}</button>
              <button type="button" className={`${quietClass} justify-start px-3 text-sm`}
                onClick={() => setAction('cover')}>{text.changeCover}</button>
              <button type="button" className={`${quietClass} justify-start px-3 text-sm`}
                onClick={() => setAction('export')}>{exportText.action}</button>
              <button type="button" className={`${quietClass} justify-start px-3 text-sm`}
                onClick={() => setAction('delete')}>{text.delete}</button>
            </div>
          </>
        )}
        {action === 'export' && <ExportActions storyId={story.id} text={exportText} cancelText={text.cancel}
          descriptionId="story-export-description" onClose={dismiss} isCurrent={() => !!dialogRef.current?.open}
          read={(path, signal) => requestStoryApi(path, onUnauthorized, {
            userId, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          })} />}
        {editing && (
          <div className="mt-5">
            <label className="block text-sm font-semibold" htmlFor="story-title">{text.title}</label>
            <input
              ref={(element) => { initialFocus.current = element }}
              id="story-title"
              className="mt-2 min-h-tap w-full rounded-md border border-muted bg-surface px-3"
              value={title}
              readOnly={busy}
              dir="auto"
              aria-invalid={error === 'validation' || undefined}
              aria-describedby={error === 'validation' ? 'story-action-error' : undefined}
              onChange={(event) => { setTitle(event.target.value); setError(undefined) }}
            />
          </div>
        )}
        {action === 'cover' && (
          <fieldset className="mt-5 min-w-0" disabled={busy}>
            <legend className="text-sm font-semibold">{text.coverColor}</legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {STORY_COVER_COLORS.map((color) => (
                <label key={color} className="cover-swatch">
                  <input className="sr-only" type="radio" name="cover-color" value={color}
                    checked={color === coverColor} onChange={() => setCoverColor(color)} />
                  <span className="cover-swatch-chip" data-cover-color={color} aria-hidden="true" />
                  <span>{coverColorNames[language][color]}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {action === 'delete' && (
          <>
            <p className="mt-3 wrap-anywhere font-semibold"><bdi>{story.title}</bdi></p>
            <p id="story-delete-warning" className={`mt-2 ${detailClass}`}>{text.deleteWarning}</p>
          </>
        )}
        {error && <p id="story-action-error" role="alert" className={`mt-3 ${detailClass}`}>
          {error === 'validation' ? text.titleHelp(STORY_TITLE_LIMIT)
            : error === 'missing' ? text.unavailable
            : { actions: text.unavailable, rename: text.renameError, cover: text.coverError, delete: text.deleteError,
              export: exportText.failed }[action]}
        </p>}
        <p role="status" className="sr-only">{busy && (action === 'rename' ? text.savingName
          : action === 'cover' ? text.savingCover : text.deleting)}</p>
        {action !== 'export' && <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            ref={action === 'delete' ? (element) => { initialFocus.current = element } : undefined}
            type="button"
            className={`${quietClass} px-4 text-sm`}
            onClick={dismiss}
            disabled={busy}
          >{text.cancel}</button>
          {action !== 'actions' && (
            <button type="submit" className={buttonClass} disabled={busy}>
              {action === 'rename' ? (busy ? text.savingName : text.saveName)
                : action === 'cover' ? (busy ? text.savingCover : text.saveCover)
                : (busy ? text.deleting : text.confirmDelete)}
            </button>
          )}
        </div>}
      </form>
    </dialog>
  )
}

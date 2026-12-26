import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { DECK_KINDS, parseDeckDraft, type DeckDraft, type DeckEntry, type DeckKind, type DeckPage } from '../../shared/decks'
import type { Language } from '../i18n'
import { storiesApi, StoryApiError, type requestStoryApi } from '../library/api'
import { DeckConnections } from './DeckConnections'
import { DeckMentions } from './DeckMentions'
import { DeckProfile, deckKinds } from './DeckProfile'
import './deck.css'

type RequestOptions = Parameters<typeof requestStoryApi>[2]
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>

const copy = {
  en: {
    title: 'Story deck', about: 'Notes on the people, things, and places in this story.',
    types: 'Entry types', entries: 'Entries',
    close: 'Close', browse: 'Back to entries', loading: 'Loading entries…', opening: 'Opening entry…',
    emptySummary: 'No summary yet', more: 'Load more', retry: 'Try again', listing: 'Could not load entries.',
    openError: 'Could not open this entry.', missing: 'This entry is no longer available.',
    discard: 'Discard your unsaved changes to this entry?', remove: 'Delete entry',
    deleteConfirm: 'Delete this entry, its connections, and its saved passages? This cannot be undone.',
    save: 'Save entry', saving: 'Saving entry…', deleting: 'Deleting entry…', saved: 'Entry saved.',
    removed: 'Entry deleted.', reload: 'Reload saved entry',
    invalid: 'Enter a name and check the field limits before saving.',
    saveError: 'Could not save the entry. Your changes are still here.',
    deleteError: 'Could not delete the entry.',
    conflict: 'This entry changed elsewhere. Reload the saved version before trying again.',
  },
  id: {
    title: 'Katalog cerita', about: 'Catatan tentang tokoh, benda, dan tempat dalam cerita ini.',
    types: 'Jenis entri', entries: 'Entri',
    close: 'Tutup', browse: 'Kembali ke daftar', loading: 'Memuat daftar…', opening: 'Membuka entri…',
    emptySummary: 'Belum ada ringkasan', more: 'Muat lebih banyak', retry: 'Coba lagi', listing: 'Daftar tidak dapat dimuat.',
    openError: 'Entri ini tidak dapat dibuka.', missing: 'Entri ini sudah tidak tersedia.',
    discard: 'Buang perubahan yang belum disimpan pada entri ini?', remove: 'Hapus entri',
    deleteConfirm: 'Hapus entri ini beserta kaitan dan kutipan tersimpannya? Tindakan ini tidak dapat dibatalkan.',
    save: 'Simpan entri', saving: 'Menyimpan entri…', deleting: 'Menghapus entri…', saved: 'Entri disimpan.',
    removed: 'Entri dihapus.', reload: 'Muat ulang entri tersimpan',
    invalid: 'Masukkan nama dan periksa batas isian sebelum menyimpan.',
    saveError: 'Entri tidak dapat disimpan. Perubahan masih ada di sini.',
    deleteError: 'Entri tidak dapat dihapus.',
    conflict: 'Entri ini berubah di tempat lain. Muat ulang versi tersimpan sebelum mencoba lagi.',
  },
} as const

const blank = (kind: DeckKind): DeckDraft => ({ kind, name: '', summary: '', details: {} })
const toDraft = ({ kind, name, summary, details }: DeckEntry): DeckDraft => ({ kind, name, summary, details })
const statusOf = (error: unknown) => error instanceof StoryApiError ? error.status : undefined

type Editor = { entry?: DeckEntry; draft: DeckDraft }
type Retry = { kind: 'page'; category: DeckKind; after?: string } | { kind: 'entry'; id: string; reload: boolean }
type Issue = { message: 'listing' | 'openError' | 'missing' | 'invalid' | 'saveError' | 'deleteError'; retry?: Retry }
type Work = 'loading' | 'opening' | 'saving' | 'deleting'

export function DeckDialog({ language, storyId, request, trigger, onClose, onAccessLost }: {
  language: Language
  storyId: string
  request: Request
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onAccessLost: () => void
}) {
  const text = copy[language]
  const labels = deckKinds[language]
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const profileForm = useRef<HTMLFormElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const entryHeading = useRef<HTMLHeadingElement>(null)
  const lifetime = useRef<AbortController>(null)
  const pending = useRef<{ work: Work }>(undefined)
  const connectionMutation = useRef<symbol>(undefined)
  const denied = useRef(false)
  const navigateFocus = useRef(false)
  const [kind, setKind] = useState<DeckKind>('character')
  const [page, setPage] = useState<DeckPage>()
  const [editor, setEditor] = useState<Editor>()
  const [issue, setIssue] = useState<Issue>()
  const [blocked, setBlocked] = useState<'conflict' | 'missing'>()
  const [work, setWork] = useState<Work>()
  const [connectionBusy, setConnectionBusy] = useState(false)
  const [notice, setNotice] = useState<'saved' | 'removed'>()
  const base = `${storiesApi(storyId)}/deck`
  const entryId = editor?.entry?.id
  const editing = !!editor
  const baseline = editor?.entry ? toDraft(editor.entry) : blank(kind)
  const dirty = !!editor && (
    editor.draft.name !== baseline.name || editor.draft.summary !== baseline.summary ||
    Object.keys({ ...baseline.details, ...editor.draft.details }).some((key) => {
      const field = key as keyof DeckDraft['details']
      return (baseline.details[field] ?? '') !== (editor.draft.details[field] ?? '')
    })
  )

  // Connections share the dialog's access and abort boundary, but have their own UI state.
  const scopedRequest = useCallback(async <T,>(path: string, options?: RequestOptions): Promise<T> => {
    const scope = lifetime.current
    if (!scope || scope.signal.aborted || denied.current) throw new DOMException('Aborted', 'AbortError')
    const signal = options?.signal ? AbortSignal.any([scope.signal, options.signal]) : scope.signal
    try {
      const result = await request<T>(path, { ...options, signal })
      signal.throwIfAborted()
      return result
    } catch (error) {
      const accessError = (failure: unknown) => failure instanceof StoryApiError &&
        (failure.status === 401 || (failure.status === 403 && failure.code !== 'FORBIDDEN_ORIGIN'))
      let lostAccess = accessError(error)
      if (!signal.aborted && statusOf(error) === 404) {
        if (path.split('?')[0] === base) {
          lostAccess = true
        } else {
          // An entry-level 404 can mean deletion of the entry or loss of the story.
          try {
            await request<DeckPage>(`${base}?kind=character`, { signal, cache: 'no-store' })
          } catch (probeError) {
            lostAccess = statusOf(probeError) === 404 || accessError(probeError)
          }
        }
      }
      if (!signal.aborted && lostAccess) {
        denied.current = true
        scope.abort()
        onAccessLost()
      }
      throw error
    }
  }, [base, onAccessLost, request])

  const requestConnection = useCallback(async <T,>(path: string, options?: RequestOptions): Promise<T> => {
    if (!options?.method) return scopedRequest<T>(path, options)
    const scope = lifetime.current
    if (!scope || scope.signal.aborted || options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (pending.current || connectionMutation.current) throw new Error('Deck operation in progress')
    const mutation = Symbol()
    connectionMutation.current = mutation
    setConnectionBusy(true)
    try {
      return await scopedRequest<T>(path, options)
    } finally {
      if (connectionMutation.current === mutation) {
        connectionMutation.current = undefined
        if (!scope.signal.aborted) setConnectionBusy(false)
      }
    }
  }, [scopedRequest])

  useLayoutEffect(() => {
    const scope = new AbortController()
    lifetime.current = scope
    const element = dialog.current!
    const opener = trigger.current
    element.showModal()
    heading.current?.focus()
    return () => {
      scope.abort()
      pending.current = undefined
      connectionMutation.current = undefined
      element.close()
      if (opener?.isConnected && !opener.disabled) opener.focus()
    }
  }, [trigger])

  useLayoutEffect(() => {
    if (!navigateFocus.current) return
    navigateFocus.current = false
    const target = editing ? entryHeading : heading
    target.current?.focus()
  }, [editing, entryId])

  useEffect(() => {
    if (!dirty && !connectionBusy) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, connectionBusy])

  async function run(next: Work, action: (signal: AbortSignal) => Promise<void>, fail: (error: unknown) => void) {
    const scope = lifetime.current
    if (!scope || scope.signal.aborted || pending.current || connectionMutation.current) return
    const token = { work: next }
    pending.current = token
    setWork(next)
    setIssue(undefined)
    try {
      await action(scope.signal)
    } catch (error) {
      if (!scope.signal.aborted) fail(error)
    } finally {
      if (pending.current === token) {
        pending.current = undefined
        if (!scope.signal.aborted) setWork(undefined)
      }
    }
  }

  const readPage = useCallback((nextKind: DeckKind, after?: string) => {
    const query = new URLSearchParams({ kind: nextKind })
    if (after) query.set('after', after)
    return scopedRequest<DeckPage>(`${base}?${query}`, { cache: 'no-store' })
  }, [base, scopedRequest])

  function load(nextKind: DeckKind, after?: string) {
    void run('loading', async (signal) => {
      if (!after) setPage(undefined)
      const result = await readPage(nextKind, after)
      if (signal.aborted) return
      setPage((previous) => ({
        entries: after && previous ? [...previous.entries, ...result.entries] : result.entries,
        nextCursor: result.nextCursor,
      }))
    }, () => setIssue({ message: 'listing', retry: { kind: 'page', category: nextKind, after } }))
  }

  useEffect(() => {
    load('character')
    // The parent remounts the dialog when the story or session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function mayLeave() {
    return !pending.current && !connectionMutation.current && (!dirty || window.confirm(text.discard))
  }

  function close() {
    if (connectionMutation.current || pending.current?.work === 'saving' || pending.current?.work === 'deleting') return
    if (!dirty || window.confirm(text.discard)) onClose()
  }

  function browse(nextKind: DeckKind = kind) {
    navigateFocus.current = true
    setBlocked(undefined)
    setEditor(undefined)
    setKind(nextKind)
    load(nextKind)
  }

  function openEntry(id: string, reload = false) {
    if (!mayLeave()) return
    void run('opening', async (signal) => {
      const { entry } = await scopedRequest<{ entry: DeckEntry }>(entryPath(id), { cache: 'no-store' })
      if (signal.aborted) return
      navigateFocus.current = !reload
      setNotice(undefined)
      setKind(entry.kind)
      setBlocked(undefined)
      setEditor({ entry, draft: toDraft(entry) })
    }, (error) => {
      setIssue({
        message: statusOf(error) === 404 ? 'missing' : 'openError',
        retry: { kind: 'entry', id, reload },
      })
    })
  }

  function retry() {
    const next = issue?.retry
    if (next?.kind === 'entry') openEntry(next.id, next.reload)
    else if (next?.kind === 'page') load(next.category, next.after)
  }

  function entryPath(id: string) {
    return `${base}/${encodeURIComponent(id)}`
  }

  function save() {
    if (!editor || pending.current || connectionMutation.current || blocked || (!!editor.entry && !dirty)) return
    const draft = parseDeckDraft(editor.draft)
    if (!draft) {
      setIssue({ message: 'invalid' })
      return
    }
    const previous = editor.entry
    void run('saving', async (signal) => {
      setNotice(undefined)
      const { entry } = await scopedRequest<{ entry: DeckEntry }>(previous ? entryPath(previous.id) : base,
        previous ? { method: 'PUT', body: { ...draft, version: previous.version } } : { method: 'POST', body: draft })
      if (signal.aborted) return
      setEditor({ entry, draft: toDraft(entry) })
      setNotice('saved')
    }, (error) => {
      const status = statusOf(error)
      if (status === 409 || status === 404) setBlocked(status === 409 ? 'conflict' : 'missing')
      else setIssue({ message: 'saveError' })
    })
  }

  function remove() {
    const entry = editor?.entry
    if (!entry || pending.current || blocked || !mayLeave() || !window.confirm(text.deleteConfirm)) return
    void run('deleting', async (signal) => {
      await scopedRequest<void>(entryPath(entry.id), { method: 'DELETE', body: { version: entry.version } })
      if (signal.aborted) return
      setNotice('removed')
      // Refresh after this operation releases its work slot.
      setKind(entry.kind)
      setPage(undefined)
      navigateFocus.current = true
      setEditor(undefined)
    }, (error) => {
      const status = statusOf(error)
      if (status === 409 || status === 404) setBlocked(status === 409 ? 'conflict' : 'missing')
      else setIssue({ message: 'deleteError' })
    })
  }

  useEffect(() => {
    if (!editing && notice === 'removed' && !page && !work && !issue) load(kind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, notice, page, work, issue, kind])

  const locked = !!work || connectionBusy
  const closingLocked = connectionBusy || work === 'saving' || work === 'deleting'
  return (
    <dialog ref={dialog} className="story-deck" aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
        event.preventDefault()
        if (event.repeat || event.nativeEvent.isComposing || locked || blocked || !dirty ||
          !(event.target instanceof Element) || event.target.closest('.deck-mentions, .deck-connections')) return
        profileForm.current?.requestSubmit()
      }}
      onCancel={(event) => { event.preventDefault(); close() }}>
      <header className="deck-header">
        <div>
          <h2 id={titleId} ref={heading} tabIndex={-1}>{text.title}</h2>
          <p>{text.about}</p>
        </div>
        <button type="button" className="deck-button" disabled={closingLocked} onClick={close}>{text.close}</button>
      </header>
      <div className="deck-body">
        {editor ? (
          <>
            <button type="button" className="deck-button deck-back" disabled={locked}
              onClick={() => { if (mayLeave()) { setNotice(undefined); browse() } }}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"
                stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13 8H3m4 4L3 8l4-4" />
              </svg>
              {text.browse}
            </button>
            <h3 ref={entryHeading} tabIndex={-1}>
              {editor.entry ? <bdi>{editor.entry.name}</bdi> : labels[kind].add}
            </h3>
            <form ref={profileForm} className="deck-form" onSubmit={(event) => { event.preventDefault(); save() }}>
              <DeckProfile language={language} value={editor.draft} disabled={locked}
                onChange={(draft) => {
                  setEditor({ entry: editor.entry, draft })
                  setNotice(undefined)
                  if (issue?.message === 'invalid') setIssue(undefined)
                }} />
              <div className="deck-feedback">
                {blocked && <p role="alert">{text[blocked]}</p>}
                {issue && <p role="alert">{text[issue.message]}</p>}
                {issue?.retry && <button type="button" className="deck-button" disabled={locked}
                  onClick={retry}>{text.retry}</button>}
                {blocked === 'conflict' && entryId && !issue?.retry && <button type="button" className="deck-button" disabled={locked}
                  onClick={() => openEntry(entryId, true)}>{text.reload}</button>}
                <p role="status">{work ? text[work] : notice ? text[notice] : ''}</p>
              </div>
              <div className="deck-actions">
                {editor.entry && <button type="button" className="deck-button deck-remove"
                  disabled={locked || !!blocked} onClick={remove}>{text.remove}</button>}
                <button type="submit" className="deck-button deck-primary" aria-keyshortcuts="Control+S Meta+S"
                  disabled={locked || !!blocked || (!dirty && !!editor.entry)}>{text.save}</button>
              </div>
            </form>
            {editor.entry && <>
              <div className="deck-mentions">
                <DeckMentions key={editor.entry.id} language={language} storyId={storyId}
                  entry={editor.entry} request={requestConnection} operationsLocked={locked} />
              </div>
              <div className="deck-connections">
                <DeckConnections key={editor.entry.id} language={language} storyId={storyId}
                  entry={editor.entry} request={requestConnection} onOpen={openEntry} operationsLocked={locked} />
              </div>
            </>}
          </>
        ) : (
          <>
            <div className="deck-kinds" role="group" aria-label={text.types}>
              {DECK_KINDS.map((value) => (
                <button type="button" className="deck-button" key={value} aria-pressed={kind === value}
                  disabled={locked} onClick={() => {
                    if (value !== kind) { setNotice(undefined); setKind(value); load(value) }
                  }}>{labels[value].plural}</button>
              ))}
            </div>
            <div className="deck-list-heading">
              <h3>{text.entries}</h3>
              <button type="button" className="deck-button deck-primary" disabled={locked}
                onClick={() => {
                  setIssue(undefined)
                  setNotice(undefined)
                  navigateFocus.current = true
                  setEditor({ draft: blank(kind) })
                }}>{labels[kind].add}</button>
            </div>
            <div className="deck-feedback">
              <p role="status">{work ? text[work] : notice ? text[notice] : ''}</p>
              {issue && <p role="alert">{text[issue.message]}</p>}
              {issue?.retry && <button type="button" className="deck-button" disabled={locked}
                onClick={retry}>{text.retry}</button>}
            </div>
            {page?.entries.length === 0 && <p className="deck-empty">{labels[kind].empty}</p>}
            {!!page?.entries.length && (
              <ul className="deck-list" role="list">
                {page.entries.map((entry) => (
                  <li key={entry.id}>
                    <button type="button" disabled={locked} onClick={() => openEntry(entry.id)}>
                      <span className="deck-list-name"><bdi>{entry.name}</bdi></span>
                      <span className="deck-list-summary" dir="auto">{entry.summary || text.emptySummary}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {page?.nextCursor && issue?.message !== 'listing' && <button type="button" className="deck-button deck-more" disabled={locked}
              onClick={() => load(kind, page.nextCursor!)}>{text.more}</button>}
          </>
        )}
      </div>
    </dialog>
  )
}

import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { DECK_KINDS, type DeckKind, type DeckPage } from '../../shared/decks'
import { MENTION_LIMIT, type DeckMention } from '../../shared/mentions'
import type { ContinuationConfig } from '../editor/ContinuationReview'
import { ContinuationError } from '../editor/continuation'
import { EditorDialog } from '../editor/EditorDialog'
import { captureMention, prepareMention } from '../editor/mentionSelection'
import { storiesApi, StoryApiError, type requestStoryApi } from '../library/api'
import { buttonClass, detailClass, quietClass } from '../ui'

const copy = {
  en: {
    title: 'Link passage',
    invalid: `Select some chapter text (up to ${MENTION_LIMIT.toLocaleString('en')} characters; some count as two). A blank selection won’t work.`,
    about: 'Linking saves the chapter and stores the original quote separately in the story deck, even if the chapter changes later.',
    kind: 'Entry type', entry: 'Deck entry', choose: 'Choose an entry',
    kinds: { character: 'Characters', item: 'Items', location: 'Locations' },
    empty: 'No entries of this type yet. Choose another type or add an entry in the story deck first.',
    loading: 'Loading entries.', more: 'Load more', retry: 'Try again',
    listError: 'Could not load deck entries.',
    cancel: 'Cancel', link: 'Link', saving: 'Linking passage…', saved: 'Passage linked.',
    offline: 'You’re offline. Reconnect before linking the passage.',
    session: 'You no longer have access. Reopen the story before linking a passage.',
    stale: 'Close this dialog and select the passage again. If the chapter changed elsewhere, resolve the save conflict first.',
    missing: 'The chapter or entry is no longer available. Reopen the story and try again.',
    sync: 'Could not save the chapter. Check its save status before linking again.',
    failed: 'Could not confirm the link. Close this dialog and check the deck entry before trying again.',
  },
  id: {
    title: 'Tautkan kutipan',
    invalid: `Pilih teks bab (maksimal ${MENTION_LIMIT.toLocaleString('id')} karakter; beberapa dihitung dua). Pilihan tidak boleh kosong atau hanya berisi spasi.`,
    about: 'Saat menautkan, bab disimpan dan kutipan asli disimpan terpisah di katalog cerita, meski bab berubah nanti.',
    kind: 'Jenis entri', entry: 'Entri katalog', choose: 'Pilih entri',
    kinds: { character: 'Tokoh', item: 'Benda', location: 'Lokasi' },
    empty: 'Belum ada entri jenis ini. Pilih jenis lain atau tambahkan entri di katalog cerita terlebih dahulu.',
    loading: 'Memuat daftar entri.', more: 'Muat lebih banyak', retry: 'Coba lagi',
    listError: 'Daftar entri katalog tidak dapat dimuat.',
    cancel: 'Batal', link: 'Tautkan', saving: 'Menautkan kutipan…', saved: 'Kutipan ditautkan.',
    offline: 'Kamu sedang luring. Sambungkan kembali sebelum menautkan kutipan.',
    session: 'Kamu tidak lagi memiliki akses. Buka kembali cerita sebelum menautkan kutipan.',
    stale: 'Tutup dialog ini dan pilih kembali kutipannya. Jika bab berubah di tempat lain, selesaikan konflik penyimpanan terlebih dahulu.',
    missing: 'Bab atau entri sudah tidak tersedia. Buka kembali cerita dan coba lagi.',
    sync: 'Bab tidak dapat disimpan. Periksa status penyimpanan sebelum mencoba lagi.',
    failed: 'Tautan tidak dapat dikonfirmasi. Tutup dialog ini dan periksa entri katalog sebelum mencoba lagi.',
  },
} as const

type Capture = NonNullable<ReturnType<typeof captureMention>> & { editSeq: number }
type Notice = 'invalid' | 'saved' | 'session'
type Issue = 'offline' | 'stale' | 'missing' | 'sync' | 'failed'
type PageRetry = { after?: string }
const field = 'block min-h-tap w-full min-w-0 rounded-md border border-muted bg-surface px-3 text-sm text-ink disabled:bg-raised'
const quiet = `${quietClass} px-3 text-sm`

export function LinkPassage({ editor, config, request, locked }: {
  editor: Editor
  config: ContinuationConfig
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  locked: boolean
}) {
  const { sync, userId, sessionId, storyId, volumeId, language } = config
  const text = copy[language]
  const base = `${storiesApi(storyId)}/deck`
  const trigger = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const returnFocus = useRef(false)
  const scope = useRef<AbortController>(null)
  const pending = useRef<'list' | 'link' | undefined>(undefined)
  const noticeId = useId()
  const [capture, setCapture] = useState<Capture>()
  const [notice, setNotice] = useState<Notice>()
  const [kind, setKind] = useState<DeckKind>('character')
  const [entryId, setEntryId] = useState('')
  const [page, setPage] = useState<DeckPage>()
  const [retry, setRetry] = useState<PageRetry>()
  const [work, setWork] = useState<'list' | 'link'>()
  const [issue, setIssue] = useState<Issue>()
  const [offline, setOffline] = useState(sync.state.offline)

  useLayoutEffect(() => {
    setCapture(undefined)
    setNotice(undefined)
    return () => {
      scope.current?.abort()
      scope.current = null
      pending.current = undefined
    }
  }, [editor, sync, userId, sessionId, storyId, volumeId, language, locked])

  useLayoutEffect(() => {
    if (!capture && returnFocus.current) {
      returnFocus.current = false
      trigger.current?.focus()
    }
  }, [capture])

  useLayoutEffect(() => {
    const dialog = form.current?.closest('dialog')
    if (!dialog) return
    function suppressSave(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    // Include focus on the dialog itself if its controls are temporarily disabled.
    dialog.addEventListener('keydown', suppressSave, true)
    return () => dialog.removeEventListener('keydown', suppressSave, true)
  }, [capture])

  useLayoutEffect(() => {
    if (!notice || notice === 'session' || capture) return
    function clear() { setNotice(undefined) }
    editor.on('selectionUpdate', clear)
    editor.on('update', clear)
    return () => {
      editor.off('selectionUpdate', clear)
      editor.off('update', clear)
    }
  }, [editor, notice, capture])

  function finish(message?: Notice) {
    scope.current?.abort()
    scope.current = null
    pending.current = undefined
    returnFocus.current = true
    setCapture(undefined)
    setNotice(message)
  }

  const { isCurrent } = config
  useLayoutEffect(() => {
    function check() {
      setOffline(sync.state.offline)
      if (!scope.current) return
      if (sync.state.issue === 'session') finish('session')
      else if (!isCurrent() || !sync.continuationSnapshot.available) finish()
    }
    check()
    return sync.watchContinuation(check)
  }, [sync, isCurrent])

  function active(controller: AbortController) {
    return scope.current === controller && !controller.signal.aborted && !editor.isDestroyed && isCurrent()
  }

  function accessLost(error: unknown) {
    return error instanceof StoryApiError &&
      (error.status === 401 || (error.status === 403 && error.code !== 'FORBIDDEN_ORIGIN'))
  }

  async function load(category: DeckKind, after?: string) {
    const controller = scope.current
    if (!controller || !active(controller) || pending.current) return
    pending.current = 'list'
    setWork('list')
    setRetry(undefined)
    try {
      const query = new URLSearchParams({ kind: category })
      if (after !== undefined) query.set('after', after)
      const result = await request<DeckPage>(`${base}?${query}`, { signal: controller.signal, cache: 'no-store' })
      if (active(controller)) {
        setPage((previous) => after && previous
          ? { ...result, entries: [...previous.entries, ...result.entries] }
          : result)
      }
    } catch (error) {
      if (!active(controller)) return
      if (accessLost(error) || (error instanceof StoryApiError && error.status === 404)) finish('session')
      else setRetry({ after })
    } finally {
      if (scope.current === controller) {
        pending.current = undefined
        if (active(controller)) setWork(undefined)
      }
    }
  }

  function open() {
    if (scope.current || locked || editor.isDestroyed || !editor.isEditable || !isCurrent()) return
    const selected = captureMention(editor.state)
    if (!selected) {
      setNotice('invalid')
      return
    }
    scope.current = new AbortController()
    setCapture({ ...selected, editSeq: sync.continuationSnapshot.editSeq })
    setNotice(undefined)
    setPage(undefined)
    setRetry(undefined)
    setIssue(undefined)
    setWork(undefined)
    setEntryId('')
    setKind('character')
    void load('character')
  }

  async function link(selected: Capture) {
    const controller = scope.current
    if (!controller || !active(controller) || locked || pending.current ||
      !page?.entries.some((entry) => entry.id === entryId) ||
      issue === 'stale' || issue === 'missing' || issue === 'failed') return
    if (sync.state.offline) {
      setIssue('offline')
      return
    }
    pending.current = 'link'
    setWork('link')
    setIssue(undefined)
    let posted = false
    try {
      const body = await prepareMention({
        sync, editSeq: selected.editSeq, volumeId, chapterId: sync.chapterId, range: selected.range,
        signal: controller.signal, isCurrent,
      })
      if (!active(controller)) return
      posted = true
      await request<{ mention: DeckMention }>(`${base}/${encodeURIComponent(entryId)}/mentions`, {
        method: 'POST', body, signal: controller.signal,
      })
      if (active(controller)) finish('saved')
    } catch (error) {
      if (!active(controller)) return
      if (accessLost(error) || (error instanceof ContinuationError && error.issue === 'session')) {
        finish('session')
      } else if ((error instanceof StoryApiError && error.status === 409) ||
        (error instanceof ContinuationError && error.issue === 'stale') || sync.state.issue === 'conflict') {
        setIssue('stale')
      } else if (error instanceof StoryApiError && error.status === 404) {
        setIssue('missing')
      } else if (posted) {
        // A lost response doesn't tell us whether the server created the link.
        setIssue('failed')
      } else if (sync.state.offline || (error instanceof ContinuationError && error.issue === 'offline')) {
        setIssue('offline')
      } else {
        setIssue('sync')
      }
    } finally {
      if (scope.current === controller) {
        pending.current = undefined
        if (active(controller)) setWork(undefined)
      }
    }
  }

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" className={`${quietClass} px-2 font-sans text-sm`}
      disabled={locked} aria-describedby={notice === 'invalid' ? noticeId : undefined}
      onMouseDown={(event) => { if (event.button === 0) event.preventDefault() }} onClick={open}>
      {text.title}
    </button>
    <span role="status" id={noticeId} className={`order-last ${notice ? `basis-full ${detailClass}` : 'sr-only'}`}>
      {notice && text[notice]}
    </span>
    {capture && <EditorDialog title={text.title} body={text.about} locked={work === 'link'}
      onClose={() => { if (pending.current !== 'link') finish() }}>
      <form ref={form} className="mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); void link(capture) }}>
        <blockquote dir="auto" className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-sm bg-raised px-3 py-2 font-serif">
          {capture.quote}
        </blockquote>
        <label className="grid gap-1 text-sm font-semibold">
          {text.kind}
          <select className={field} data-initial-focus value={kind} disabled={work === 'link'}
            onChange={(event) => {
              if (pending.current === 'link') return
              const category = event.target.value as DeckKind
              // Replace pending list work without allowing it to overwrite the new kind.
              if (pending.current === 'list') {
                scope.current?.abort()
                scope.current = new AbortController()
                pending.current = undefined
              }
              setKind(category)
              setPage(undefined)
              setEntryId('')
              void load(category)
            }}>
            {DECK_KINDS.map((category) => <option key={category} value={category}>{text.kinds[category]}</option>)}
          </select>
        </label>
        {!!page?.entries.length && <label className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 text-sm font-semibold">
          {text.entry}
          <select className={field} dir="auto" value={entryId} disabled={work === 'link'}
            onChange={(event) => setEntryId(event.target.value)}>
            <option value="" disabled>{text.choose}</option>
            {page.entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>}
        {work === 'list' && <p role="status" className={detailClass}>{text.loading}</p>}
        {!work && !retry && page && !page.entries.length && <p role="status" className={detailClass}>{text.empty}</p>}
        {retry && <div>
          <p role="alert" className={detailClass}>{text.listError}</p>
          <button type="button" className={quiet} disabled={!!work}
            onClick={() => void load(kind, retry.after)}>{text.retry}</button>
        </div>}
        {!retry && page?.nextCursor && <button type="button" className={quiet} disabled={!!work}
          onClick={() => void load(kind, page.nextCursor!)}>{text.more}</button>}
        {issue && (issue !== 'offline' || offline) && <p role="alert" className={detailClass}>{text[issue]}</p>}
        {offline && issue !== 'offline' && <p role="status" className={detailClass}>{text.offline}</p>}
        <p role="status" className="sr-only">{work === 'link' ? text.saving : ''}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={quiet} disabled={work === 'link'}
            onClick={() => { if (pending.current !== 'link') finish() }}>{text.cancel}</button>
          <button type="submit" className={buttonClass}
            disabled={!entryId || !!work || offline || issue === 'stale' || issue === 'missing' || issue === 'failed'}>
            {work === 'link' ? text.saving : text.link}
          </button>
        </div>
      </form>
    </EditorDialog>}
  </>
}

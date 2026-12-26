import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { DeckEntry } from '../../shared/decks'
import type { DeckMention, MentionPage } from '../../shared/mentions'
import type { Language } from '../i18n'
import { storiesApi, StoryApiError, type requestStoryApi } from '../library/api'
import { buttonClass, detailClass, quietClass } from '../ui'

type Request = <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>

const copy = {
  en: {
    heading: 'Linked passages',
    empty: 'No linked passages yet. Select text in the manuscript and choose Link passage.',
    stale: 'The source chapter has changed since this passage was linked.',
    loading: 'Loading linked passages…',
    loadFailed: 'Could not load linked passages.',
    more: 'More linked passages',
    retry: 'Try again',
    remove: 'Remove link',
    confirm: 'Remove this passage link? The manuscript will stay unchanged.',
    cancel: 'Cancel',
    removing: 'Removing link…',
    removeFailed: 'Could not remove the link. Try again.',
    removed: 'Passage link removed.',
  },
  id: {
    heading: 'Kutipan tertaut',
    empty: 'Belum ada kutipan tertaut. Pilih teks di naskah, lalu pilih Tautkan kutipan.',
    stale: 'Bab sumber telah berubah sejak kutipan ini ditautkan.',
    loading: 'Memuat kutipan tertaut…',
    loadFailed: 'Kutipan tertaut tidak dapat dimuat.',
    more: 'Kutipan tertaut lainnya',
    retry: 'Coba lagi',
    remove: 'Hapus tautan',
    confirm: 'Hapus tautan kutipan ini? Naskah tidak akan berubah.',
    cancel: 'Batal',
    removing: 'Menghapus tautan…',
    removeFailed: 'Tautan tidak dapat dihapus. Coba lagi.',
    removed: 'Tautan kutipan dihapus.',
  },
}

const quiet = `${quietClass} px-2 text-sm`

export function DeckMentions({ language, storyId, entry, request, operationsLocked }: {
  language: Language
  storyId: string
  entry: DeckEntry
  request: Request
  operationsLocked: boolean
}) {
  const text = copy[language]
  const uid = useId()
  const path = `${storiesApi(storyId)}/deck/${encodeURIComponent(entry.id)}/mentions`
  const details = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const pageButton = useRef<HTMLButtonElement>(null)
  const focusAfterPage = useRef(false)
  const read = useRef<AbortController | null>(null)
  const mutation = useRef<AbortController | null>(null)
  const refreshAfterRemove = useRef(false)
  const latestRequest = useRef(request)
  const [mentions, setMentions] = useState<DeckMention[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [load, setLoad] = useState<{ status: 'loading' | 'ready' | 'error'; cursor: string | null }>({
    status: 'loading', cursor: null,
  })
  const [confirm, setConfirm] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  const [removed, setRemoved] = useState(false)

  useLayoutEffect(() => { latestRequest.current = request }, [request])
  useLayoutEffect(() => () => {
    read.current?.abort()
    read.current = null
    mutation.current?.abort()
    mutation.current = null
    refreshAfterRemove.current = false
    focusAfterPage.current = false
  }, [path])

  useLayoutEffect(() => {
    if (confirm && !removing && details.current?.open) cancel.current?.focus()
  }, [confirm, removing])

  useLayoutEffect(() => {
    if (!focusAfterPage.current || load.status === 'loading') return
    focusAfterPage.current = false
    if (details.current?.open && document.activeElement === document.body) {
      (pageButton.current ?? summary.current)?.focus()
    }
  }, [load])

  async function loadPage(cursor: string | null) {
    if (read.current || mutation.current || !details.current?.open) return
    const controller = new AbortController()
    read.current = controller
    setLoad({ status: 'loading', cursor })
    try {
      const url = cursor ? `${path}?after=${encodeURIComponent(cursor)}` : path
      const page = await latestRequest.current<MentionPage>(url, { signal: controller.signal, cache: 'no-store' })
      if (controller.signal.aborted) return
      setMentions((current) => [...new Map([
        ...(cursor ? current : []), ...page.mentions,
      ].map((mention) => [mention.id, mention])).values()])
      setNext(page.nextCursor)
      setLoad({ status: 'ready', cursor })
    } catch {
      if (!controller.signal.aborted) setLoad({ status: 'error', cursor })
    } finally {
      if (read.current === controller) read.current = null
    }
  }

  async function removeLink(id: string) {
    if (operationsLocked || mutation.current || read.current || !details.current?.open) return
    const controller = new AbortController()
    mutation.current = controller
    setRemoving(true)
    setRemoved(false)
    setRemoveFailed(false)
    try {
      try {
        await latestRequest.current<void>(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE', signal: controller.signal })
      } catch (error) {
        // A retry after an interrupted response may find the link already gone.
        if (!(error instanceof StoryApiError) || error.status !== 404) throw error
      }
      if (controller.signal.aborted) return
      const restoreFocus = details.current?.open && (
        document.activeElement === document.body || details.current.contains(document.activeElement)
      )
      setMentions((current) => current.filter((mention) => mention.id !== id))
      setConfirm(null)
      setRemoved(true)
      if (restoreFocus) summary.current?.focus()
    } catch {
      if (!controller.signal.aborted) setRemoveFailed(true)
    } finally {
      if (mutation.current === controller) {
        mutation.current = null
        setRemoving(false)
        if (refreshAfterRemove.current) {
          refreshAfterRemove.current = false
          void loadPage(null)
        }
      }
    }
  }

  return (
    <details ref={details} className="mt-6 min-w-0 border-t border-hairline text-sm" onToggle={(event) => {
      if (event.currentTarget.open) {
        if (mutation.current) refreshAfterRemove.current = true
        else void loadPage(null)
      } else {
        read.current?.abort()
        read.current = null
        refreshAfterRemove.current = false
        focusAfterPage.current = false
        if (!mutation.current) {
          setConfirm(null)
          setRemoveFailed(false)
        }
        setRemoved(false)
      }
    }}>
      <summary ref={summary} className="min-h-tap cursor-pointer py-3 font-semibold">{text.heading}</summary>
      <div className="grid min-w-0 gap-2 pb-2">
        {mentions.length > 0 && <ul className="divide-y divide-hairline">
          {mentions.map((mention) => <li key={mention.id} className="grid min-w-0 gap-2 py-3">
            <p className={`${detailClass} wrap-anywhere`}>
              <bdi>{mention.volumeTitle}</bdi> · <bdi>{mention.chapterTitle}</bdi>
            </p>
            <blockquote dir="auto" className="whitespace-pre-wrap wrap-anywhere font-serif text-base leading-relaxed">{mention.quote}</blockquote>
            {mention.stale && <p className={detailClass}>{text.stale}</p>}
            {confirm === mention.id ? <div className="grid gap-2">
              <p id={`${uid}-confirm`}>{text.confirm}</p>
              <div className="flex flex-wrap gap-2">
                <button ref={cancel} type="button" className={quiet} disabled={removing} onClick={() => {
                  setConfirm(null)
                  setRemoveFailed(false)
                  requestAnimationFrame(() => {
                    if (details.current?.open) document.getElementById(`${uid}-${mention.id}`)?.focus()
                  })
                }}>{text.cancel}</button>
                <button type="button" className={buttonClass} aria-describedby={`${uid}-confirm`}
                  disabled={operationsLocked || removing || load.status === 'loading'}
                  onClick={() => void removeLink(mention.id)}>
                  {removing ? text.removing : text.remove}
                </button>
              </div>
              {removeFailed && <p role="alert" className={detailClass}>{text.removeFailed}</p>}
            </div> : <button type="button" id={`${uid}-${mention.id}`} className={`${quiet} justify-self-start`}
              disabled={operationsLocked || removing || confirm !== null || load.status === 'loading'}
              aria-label={`${text.remove}: ${mention.chapterTitle}`}
              onClick={() => {
                setConfirm(mention.id)
                setRemoveFailed(false)
                setRemoved(false)
              }}>{text.remove}</button>}
          </li>)}
        </ul>}
        {load.status === 'ready' && mentions.length === 0 && !next && <p className={detailClass}>{text.empty}</p>}
        {load.status === 'loading' && <p role="status" className={detailClass}>{text.loading}</p>}
        {load.status === 'error' && <p role="alert" className={detailClass}>{text.loadFailed}</p>}
        {(next || load.status === 'error' || (load.status === 'loading' && focusAfterPage.current)) &&
          <button ref={pageButton} type="button" className={`${quiet} justify-self-start`}
            aria-disabled={confirm !== null || load.status === 'loading'} onClick={() => {
              if (confirm || mutation.current || read.current || load.status === 'loading') return
              focusAfterPage.current = true
              void loadPage(load.status === 'error' ? load.cursor : next)
            }}>{load.status === 'error' ? text.retry : text.more}</button>}
        <p role="status" className="sr-only">{removed && text.removed}</p>
      </div>
    </details>
  )
}
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { DECK_LINK_LIMIT, type DeckEntry, type DeckKind, type DeckLink, type DeckPage } from '../../shared/decks'
import type { Language } from '../i18n'
import { storiesApi, StoryApiError, type requestStoryApi } from '../library/api'
import { buttonClass, detailClass, quietClass } from '../ui'
import { deckKinds, visibleDeckKinds } from './DeckProfile'

type Request = <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>

const copy = {
  en: {
    heading: 'Connections', independent: 'Connections save separately from entry edits.',
    incoming: 'Incoming', outgoing: 'Outgoing', empty: 'No connections yet.',
    remove: 'Remove', confirm: 'Remove this connection?', cancel: 'Cancel',
    removing: 'Removing…', removeFailed: 'Could not remove the connection. Try again.',
    removed: 'Connection removed.', added: 'Connection added.',
    linkFailed: 'Could not load connections.', targetFailed: 'Could not load entries.',
    retry: 'Try again', loading: 'Loading…', moreLinks: 'More connections', moreTargets: 'More entries',
    add: 'Add connection', adding: 'Adding…', addFailed: 'Could not add the connection. Try again.',
    unavailable: 'That entry is no longer available. Choose another entry.',
    kind: 'Entry type', target: 'Connect to', choose: 'Choose an entry', noTargets: 'No other entries of this type.',
    label: 'Relationship', labelHelp: (limit: number) => `Enter a relationship, up to ${limit} characters.`,
  },
  id: {
    heading: 'Koneksi', independent: 'Koneksi disimpan terpisah dari perubahan entri.',
    incoming: 'Masuk', outgoing: 'Keluar', empty: 'Belum ada koneksi.',
    remove: 'Hapus', confirm: 'Hapus koneksi ini?', cancel: 'Batal',
    removing: 'Menghapus…', removeFailed: 'Koneksi tidak dapat dihapus. Coba lagi.',
    removed: 'Koneksi dihapus.', added: 'Koneksi ditambahkan.',
    linkFailed: 'Koneksi tidak dapat dimuat.', targetFailed: 'Entri tidak dapat dimuat.',
    retry: 'Coba lagi', loading: 'Memuat…', moreLinks: 'Koneksi lainnya', moreTargets: 'Entri lainnya',
    add: 'Tambah koneksi', adding: 'Menambahkan…', addFailed: 'Koneksi tidak dapat ditambahkan. Coba lagi.',
    unavailable: 'Entri itu tidak lagi tersedia. Pilih entri lain.',
    kind: 'Jenis entri', target: 'Hubungkan ke', choose: 'Pilih entri', noTargets: 'Tidak ada entri lain jenis ini.',
    label: 'Hubungan', labelHelp: (limit: number) => `Isi hubungan, maksimal ${limit} karakter.`,
  },
}

function appendUnique<T extends { id: string }>(current: T[], incoming: T[]) {
  return [...new Map([...current, ...incoming].map((item) => [item.id, item])).values()]
}

function usePages<T extends { id: string }, K extends string>(path: string | null, field: K, request: Request) {
  const active = useRef<AbortController | null>(null)
  const latestRequest = useRef(request)
  useLayoutEffect(() => { latestRequest.current = request }, [request])
  const [rows, setRows] = useState<T[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [path])

  const loadPage = useCallback(async (base: string, cursor: string | null) => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setState('loading')
    try {
      const url = cursor ? `${base}${base.includes('?') ? '&' : '?'}after=${encodeURIComponent(cursor)}` : base
      const page = await latestRequest.current<Record<K, T[]> & { nextCursor: string | null }>(url, {
        signal: controller.signal, cache: 'no-store',
      })
      if (controller.signal.aborted) return
      setRows((current) => appendUnique(cursor ? current : [], page[field]))
      setNext(page.nextCursor)
      setState('ready')
    } catch {
      if (!controller.signal.aborted) setState('error')
    } finally {
      if (active.current === controller) active.current = null
    }
  }, [field])

  useEffect(() => {
    setRows([])
    setNext(null)
    if (path) void loadPage(path, null)
  }, [path, loadPage])

  return {
    rows, setRows, next, state,
    more: () => { if (path) void loadPage(path, next) },
    refresh: () => {
      if (!path || active.current) return
      setRows([])
      setNext(null)
      void loadPage(path, null)
    },
  }
}

const quiet = `${quietClass} px-2 text-sm`
const fieldClass = 'min-h-tap w-full min-w-0 rounded-md border border-muted bg-surface px-3 text-sm text-ink'

export function DeckConnections({ language, storyId, entry, request, onOpen, operationsLocked }: {
  language: Language
  storyId: string
  entry: DeckEntry
  request: Request
  onOpen: (id: string) => void
  operationsLocked: boolean
}) {
  const text = copy[language]
  const kinds = deckKinds[language]
  const uid = useId()
  const [expanded, setExpanded] = useState(false)
  const [kind, setKind] = useState<DeckKind>('character')
  const [targetId, setTargetId] = useState('')
  const [label, setLabel] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState<'add' | 'remove' | null>(null)
  const [error, setError] = useState<'addFailed' | 'removeFailed' | 'unavailable' | null>(null)
  const [notice, setNotice] = useState<'added' | 'removed' | null>(null)
  const mutation = useRef<AbortController | null>(null)
  const summary = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const removeTrigger = useRef<HTMLButtonElement>(null)
  const labelField = useRef<HTMLInputElement>(null)
  const deckPath = `${storiesApi(storyId)}/deck`
  const linkPath = `${deckPath}/${encodeURIComponent(entry.id)}/links`
  // Keep loaded pages and the in-progress draft when the disclosure is folded.
  const links = usePages<DeckLink, 'links'>(expanded ? linkPath : null, 'links', request)
  const targets = usePages<DeckPage['entries'][number], 'entries'>(expanded ? `${deckPath}?kind=${kind}` : null, 'entries', request)
  const visibleLinks = links.rows.filter((link) => visibleDeckKinds.includes(link.otherKind))
  const choices = targets.rows.filter((target) => target.id !== entry.id && target.kind === kind)
  const selected = choices.some((target) => target.id === targetId)

  useLayoutEffect(() => () => {
    mutation.current?.abort()
    mutation.current = null
  }, [linkPath])

  useEffect(() => {
    if (confirm) cancel.current?.focus()
  }, [confirm])

  async function save(action: 'add' | 'remove', linkId?: string) {
    if (operationsLocked || mutation.current || links.state === 'loading') return
    const value = label.trim()
    if (action === 'add') {
      if (!selected || targets.state === 'loading') return
      if (!value || Array.from(value).length > DECK_LINK_LIMIT) {
        setInvalid(true)
        labelField.current?.focus()
        return
      }
    }
    const controller = new AbortController()
    mutation.current = controller
    setBusy(action)
    setNotice(null)
    setError(null)
    try {
      if (action === 'add') {
        const { link } = await request<{ link: DeckLink }>(linkPath, {
          method: 'POST', body: { targetId, label: value }, signal: controller.signal,
        })
        if (controller.signal.aborted) return
        links.setRows((current) => appendUnique(current, [link]))
        setLabel('')
        setTargetId('')
        setNotice('added')
      } else if (linkId) {
        try {
          await request<void>(`${linkPath}/${encodeURIComponent(linkId)}`, { method: 'DELETE', signal: controller.signal })
        } catch (failure) {
          if (!(failure instanceof StoryApiError) || failure.status !== 404) throw failure
          // A retry after a lost response may find the connection already gone.
        }
        if (controller.signal.aborted) return
        links.setRows((current) => current.filter((link) => link.id !== linkId))
        setConfirm(null)
        summary.current?.focus()
        setNotice('removed')
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      if (action === 'add' && failure instanceof StoryApiError && failure.status === 404) {
        setTargetId('')
        targets.refresh()
        setError('unavailable')
      } else {
        setError(action === 'add' ? 'addFailed' : 'removeFailed')
      }
    } finally {
      if (mutation.current === controller) {
        mutation.current = null
        setBusy(null)
      }
    }
  }

  return (
    <details className="mt-6 min-w-0 border-t border-hairline text-sm" onToggle={(event) => {
      if (event.currentTarget.open) setExpanded(true)
    }}>
      <summary ref={summary} className="min-h-tap cursor-pointer py-3 font-semibold">{text.heading}</summary>
      <div className="grid min-w-0 gap-4 pb-2">
        <p className={detailClass}>{text.independent}</p>
        <div>
          {visibleLinks.length > 0 && <ul className="divide-y divide-hairline">
            {visibleLinks.map((link) => {
              const outgoing = link.sourceId === entry.id
              return <li key={link.id} className="py-2">
                <div className="flex flex-wrap items-start justify-between gap-x-2">
                  <div className="min-w-0 flex-1 basis-36 wrap-anywhere">
                    <p dir="auto" className="font-medium">{link.label}</p>
                    <p className={detailClass}>{outgoing ? text.outgoing : text.incoming} · {kinds[link.otherKind].singular}</p>
                    <button type="button" className={`${quietClass} max-w-full items-start text-start underline underline-offset-4`}
                      disabled={operationsLocked} onClick={() => onOpen(outgoing ? link.targetId : link.sourceId)}>
                      <bdi className="min-w-0 py-2.5 wrap-anywhere">{link.otherName}</bdi>
                    </button>
                  </div>
                  <button type="button" className={quiet} disabled={operationsLocked || busy !== null || confirm === link.id}
                    aria-label={`${text.remove}: ${link.label} — ${link.otherName}`}
                    onClick={(event) => {
                      removeTrigger.current = event.currentTarget
                      setConfirm(link.id)
                      setError(null)
                    }}>{text.remove}</button>
                </div>
                {confirm === link.id && <div className="mt-2 grid gap-1 border-t border-hairline pt-2">
                  <p id={`${uid}-confirm`}>{text.confirm}</p>
                  <div className="flex flex-wrap gap-2">
                    <button ref={cancel} type="button" className={quiet} disabled={busy !== null} onClick={() => {
                      setConfirm(null)
                      setError(null)
                      requestAnimationFrame(() => removeTrigger.current?.focus())
                    }}>{text.cancel}</button>
                    <button type="button" className={buttonClass} aria-describedby={`${uid}-confirm`}
                      disabled={operationsLocked || busy !== null || links.state === 'loading'} onClick={() => void save('remove', link.id)}>
                      {busy === 'remove' ? text.removing : text.remove}
                    </button>
                  </div>
                  {error === 'removeFailed' && <p role="alert" className={detailClass}>{text.removeFailed}</p>}
                </div>}
              </li>
            })}
          </ul>}
          {links.state === 'ready' && visibleLinks.length === 0 && <p className={detailClass}>{text.empty}</p>}
          {links.state === 'loading' && <p role="status" className={detailClass}>{text.loading}</p>}
          {links.state === 'error' && <p role="alert" className={detailClass}>{text.linkFailed}</p>}
          {(links.next || links.state === 'error') && <button type="button" className={quiet}
            disabled={busy !== null || links.state === 'loading'} onClick={links.more}>
            {links.state === 'error' ? text.retry : text.moreLinks}
          </button>}
        </div>
        <fieldset className="grid min-w-0 gap-3 border-t border-hairline pt-3"
          onKeyDown={(event) => {
            // Do not implicitly submit the entry form if these controls are inside it.
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
              event.preventDefault()
            }
          }}>
          <legend className="sr-only">{text.add}</legend>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 font-medium">
              {text.kind}
              <select className={fieldClass} value={kind} disabled={busy !== null}
                onChange={(event) => {
                  setKind(event.target.value as DeckKind)
                  setTargetId('')
                  if (error !== 'removeFailed') setError(null)
                }}>
                {visibleDeckKinds.map((value) => <option key={value} value={value}>{kinds[value].singular}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 font-medium">
              {text.target}
              <select className={fieldClass} value={selected ? targetId : ''} dir="auto"
                disabled={busy !== null || choices.length === 0}
                onChange={(event) => {
                  setTargetId(event.target.value)
                  if (error !== 'removeFailed') setError(null)
                }}>
                <option value="">{text.choose}</option>
                {choices.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
              </select>
            </label>
          </div>
          {(targets.state !== 'ready' || targets.next || choices.length === 0) && <div>
            {targets.state === 'ready' && choices.length === 0 && !targets.next && <p className={detailClass}>{text.noTargets}</p>}
            {targets.state === 'loading' && <p role="status" className={detailClass}>{text.loading}</p>}
            {targets.state === 'error' && <p role="alert" className={detailClass}>{text.targetFailed}</p>}
            {(targets.next || targets.state === 'error') && <button type="button" className={quiet}
              disabled={busy !== null || targets.state === 'loading'} onClick={targets.more}>
              {targets.state === 'error' ? text.retry : text.moreTargets}
            </button>}
          </div>}
          <label className="grid min-w-0 gap-1 font-medium">
            {text.label}
            <input ref={labelField} className={fieldClass} dir="auto" value={label} readOnly={busy !== null}
              aria-invalid={invalid || undefined} aria-describedby={invalid ? `${uid}-length` : undefined}
              onChange={(event) => {
                setLabel(event.target.value)
                setInvalid(false)
                if (error !== 'removeFailed') setError(null)
              }} />
          </label>
          {invalid && <p id={`${uid}-length`} role="alert" className={detailClass}>{text.labelHelp(DECK_LINK_LIMIT)}</p>}
          {(error === 'addFailed' || error === 'unavailable') && <p role="alert" className={detailClass}>{text[error]}</p>}
          <button type="button" className={`${buttonClass} justify-self-start`}
            disabled={operationsLocked || !selected || busy !== null || links.state === 'loading' || targets.state === 'loading'}
            onClick={() => void save('add')}>
            {busy === 'add' ? text.adding : text.add}
          </button>
        </fieldset>
        <p role="status" className="sr-only">{notice && text[notice]}</p>
      </div>
    </details>
  )
}

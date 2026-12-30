import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ChapterVersionDetail, ChapterVersionList, ChapterVersionSummary } from '../../shared/contracts'
import { compareChapterVersions, type ComparisonBlock, type VersionComparisonRow } from '../../shared/versionComparison'
import type { Language } from '../i18n'
import type { requestStoryApi } from '../library/api'
import { buttonClass, detailClass, quietClass } from '../ui'

type VersionCopy = {
  action: string
  title: string
  note: string
  loading: string
  loadError: string
  retry: string
  savedVersions: string
  comparison: string
  current: string
  version: (version: number) => string
  from: string
  to: string
  comparing: string
  compareError: string
  same: string
  single: string
  noChanges: string
  unchanged: string
  added: string
  removed: string
  before: string
  after: string
  close: string
  heading: (level: number) => string
  empty: string
}

export const versionHistoryCopy = {
  en: {
    action: 'History', title: 'Version history',
    note: 'Compare saved versions of this chapter. Unsaved edits and conflict copies are not included.',
    loading: 'Loading saved versions…', loadError: 'Could not load version history.', retry: 'Try again',
    savedVersions: 'Saved versions', comparison: 'Comparison', current: 'Current',
    version: (version) => `Version ${version}`,
    from: 'Compare from', to: 'Compare to', comparing: 'Loading selected versions…',
    compareError: 'Could not compare these versions.', same: 'Choose two different versions to compare.',
    single: 'Only one saved version is available so far. Save changes to build version history.',
    noChanges: 'No prose differences between these versions.', unchanged: 'Unchanged',
    added: 'Added', removed: 'Removed', before: 'Before', after: 'After', close: 'Close',
    heading: (level) => `Heading ${level}`, empty: 'Blank paragraph',
  },
  id: {
    action: 'Riwayat', title: 'Riwayat versi',
    note: 'Bandingkan versi bab yang tersimpan di akun. Perubahan yang belum tersimpan dan salinan konflik tidak disertakan.',
    loading: 'Memuat versi tersimpan…', loadError: 'Riwayat versi tidak dapat dimuat.', retry: 'Coba lagi',
    savedVersions: 'Versi tersimpan', comparison: 'Perbandingan', current: 'Saat ini',
    version: (version) => `Versi ${version}`,
    from: 'Bandingkan dari', to: 'Bandingkan dengan', comparing: 'Memuat versi yang dipilih…',
    compareError: 'Versi ini tidak dapat dibandingkan.', same: 'Pilih dua versi yang berbeda untuk dibandingkan.',
    single: 'Baru ada satu versi tersimpan. Simpan perubahan untuk mulai membangun riwayat versi.',
    noChanges: 'Tidak ada perbedaan naskah di antara versi ini.', unchanged: 'Tidak berubah',
    added: 'Ditambahkan', removed: 'Dihapus', before: 'Sebelum', after: 'Sesudah', close: 'Tutup',
    heading: (level) => `Judul tingkat ${level}`, empty: 'Paragraf kosong',
  },
} satisfies Record<Language, VersionCopy>

type Request = <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
type ListState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; versions: ChapterVersionSummary[] }
type ComparisonState = { status: 'idle' | 'loading' | 'same' | 'error' } | { status: 'ready'; rows: VersionComparisonRow[] }

function formatWhen(timestamp: number, language: Language) {
  try {
    return new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-US', {
      dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(timestamp))
  } catch {
    return new Date(timestamp).toISOString()
  }
}

function optionLabel(entry: ChapterVersionSummary, text: VersionCopy, language: Language) {
  const current = entry.current ? ` (${text.current})` : ''
  return `${text.version(entry.version)}${current} · ${entry.title} · ${formatWhen(entry.updatedAt, language)}`
}

function ReadableBlock({ block, text }: { block: ComparisonBlock; text: VersionCopy }) {
  const content = block.text || text.empty
  return (
    <p
      dir="auto"
      className={block.kind === 'heading'
        ? 'wrap-anywhere font-serif text-lg font-semibold leading-snug'
        : 'whitespace-pre-wrap wrap-anywhere font-serif leading-relaxed'}
    >
      {block.kind === 'heading' && <span className="sr-only">{text.heading(block.level ?? 1)}: </span>}
      <span className={block.text ? undefined : 'text-secondary-ink'}>{content}</span>
    </p>
  )
}

export function VersionDiff({ language, rows }: { language: Language; rows: VersionComparisonRow[] }) {
  const text = versionHistoryCopy[language]
  if (!rows.length || rows.every((row) => row.kind === 'unchanged')) {
    return <p className={`mt-3 ${detailClass}`} role="status">{text.noChanges}</p>
  }
  return (
    <ol role="list" className="mt-3 divide-y divide-hairline border-y border-hairline">
      {rows.map((row, index) => {
        if (row.kind === 'unchanged') return (
          <li key={index} className="py-2.5">
            <span className="sr-only">{text.unchanged}: </span>
            <ReadableBlock block={row.block} text={text} />
          </li>
        )
        if (row.kind === 'added') return (
          <li key={index} className="border-l-2 border-ink bg-raised py-2.5 pl-3">
            <p className="mb-1 text-tiny font-semibold uppercase tracking-wide">{text.added}</p>
            <ReadableBlock block={row.block} text={text} />
          </li>
        )
        if (row.kind === 'removed') return (
          <li key={index} className="border-l-2 border-muted py-2.5 pl-3 text-secondary-ink">
            <p className="mb-1 text-tiny font-semibold uppercase tracking-wide">{text.removed}</p>
            <ReadableBlock block={row.block} text={text} />
          </li>
        )
        return (
          <li key={index} className="space-y-2 border-l-2 border-ink py-2.5 pl-3">
            <div>
              <p className="mb-1 text-tiny font-semibold uppercase tracking-wide">{text.before}</p>
              <div className="text-secondary-ink"><ReadableBlock block={row.before} text={text} /></div>
            </div>
            <div>
              <p className="mb-1 text-tiny font-semibold uppercase tracking-wide">{text.after}</p>
              <ReadableBlock block={row.after} text={text} />
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export function VersionHistory({ language, chapterId, trigger, request, onClose }: {
  language: Language
  chapterId: string
  trigger: RefObject<HTMLButtonElement | null>
  request: Request
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const noteId = useId()
  const fromId = useId()
  const toId = useId()
  const text = versionHistoryCopy[language]
  const [attempt, setAttempt] = useState(0)
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [fromVersion, setFromVersion] = useState<number>()
  const [toVersion, setToVersion] = useState<number>()
  const [compareAttempt, setCompareAttempt] = useState(0)
  const [comparison, setComparison] = useState<ComparisonState>({ status: 'idle' })

  useLayoutEffect(() => {
    const element = dialog.current!
    function suppressSave(event: KeyboardEvent) {
      // Save stays outside this read-only dialog; never flush the manuscript behind it.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    element.showModal()
    element.addEventListener('keydown', suppressSave, true)
    heading.current?.focus()
    return () => {
      element.removeEventListener('keydown', suppressSave, true)
      element.close()
      if (trigger.current?.isConnected && !trigger.current.disabled) trigger.current.focus()
    }
  }, [trigger])

  useEffect(() => {
    const controller = new AbortController()
    setList({ status: 'loading' })
    setFromVersion(undefined)
    setToVersion(undefined)
    setComparison({ status: 'idle' })
    request<ChapterVersionList>(`/api/chapters/${encodeURIComponent(chapterId)}/versions`, {
      signal: controller.signal, cache: 'no-store',
    }).then((data) => {
      if (controller.signal.aborted) return
      setList({ status: 'ready', versions: data.versions })
      const current = data.versions.find((entry) => entry.current) ?? data.versions[0]
      const previous = data.versions.find((entry) => entry.version !== current?.version) ?? current
      if (current && previous) {
        setFromVersion(previous.version)
        setToVersion(current.version)
      }
    }, () => {
      if (!controller.signal.aborted) setList({ status: 'error' })
    })
    return () => controller.abort()
  }, [attempt, chapterId, request])

  useEffect(() => {
    if (fromVersion === undefined || toVersion === undefined) {
      setComparison({ status: 'idle' })
      return
    }
    if (fromVersion === toVersion) {
      setComparison({ status: 'same' })
      return
    }
    const controller = new AbortController()
    setComparison({ status: 'loading' })
    const base = `/api/chapters/${encodeURIComponent(chapterId)}/versions`
    Promise.all([
      request<ChapterVersionDetail>(`${base}/${fromVersion}`, { signal: controller.signal, cache: 'no-store' }),
      request<ChapterVersionDetail>(`${base}/${toVersion}`, { signal: controller.signal, cache: 'no-store' }),
    ]).then(([before, after]) => {
      if (controller.signal.aborted) return
      setComparison({ status: 'ready', rows: compareChapterVersions(before.content, after.content) })
    }, () => {
      if (!controller.signal.aborted) setComparison({ status: 'error' })
    })
    return () => controller.abort()
  }, [chapterId, compareAttempt, fromVersion, request, toVersion])

  return (
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={noteId}
      className="m-auto max-h-[calc(100dvh-2.5rem)] w-[calc(100%-2.5rem)] max-w-5xl overflow-auto rounded-lg border border-hairline bg-surface p-6 text-ink shadow-[0_12px_32px_#1c19171f] backdrop:bg-ink/30"
      onCancel={(event) => { event.preventDefault(); onClose() }}>
      <div className="flex items-start justify-between gap-4">
        <h2 ref={heading} tabIndex={-1} id={titleId} className="font-serif text-2xl leading-heading tracking-heading">
          {text.title}
        </h2>
        <button type="button" className={`${quietClass} px-3 text-sm`} onClick={onClose}>{text.close}</button>
      </div>
      <p id={noteId} className={`mt-2 ${detailClass}`}>{text.note}</p>
      {list.status === 'loading' && <p role="status" className={`mt-4 ${detailClass}`}>{text.loading}</p>}
      {list.status === 'error' && (
        <div className="mt-4">
          <p role="alert" className={detailClass}>{text.loadError}</p>
          <button type="button" className={`${quietClass} mt-2 underline underline-offset-4`} onClick={() => setAttempt((value) => value + 1)}>
            {text.retry}
          </button>
        </div>
      )}
      {list.status === 'ready' && (
        <div className="mt-5 grid gap-6 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
          <section aria-label={text.savedVersions} className="min-w-0">
            <h3 className="text-sm font-semibold">{text.savedVersions}</h3>
            <ol role="list" className="mt-2 divide-y divide-hairline border-y border-hairline">
              {list.versions.map((entry) => (
                <li key={entry.version} className="py-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{text.version(entry.version)}</span>
                    {entry.current && <span className="rounded-sm bg-raised px-1.5 py-0.5 text-tiny text-secondary-ink">{text.current}</span>}
                  </div>
                  <p className="mt-0.5 wrap-anywhere" dir="auto">{entry.title}</p>
                  <p className="text-tiny text-secondary-ink">{formatWhen(entry.updatedAt, language)}</p>
                </li>
              ))}
            </ol>
          </section>
          <section aria-label={text.comparison} className="min-w-0">
            <h3 className="text-sm font-semibold">{text.comparison}</h3>
            {list.versions.length < 2 ? (
              <p role="status" className={`mt-3 ${detailClass}`}>{text.single}</p>
            ) : (
              <>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label htmlFor={fromId} className="block text-sm font-semibold">
                    {text.from}
                    <select id={fromId} value={fromVersion ?? ''} onChange={(event) => setFromVersion(Number(event.target.value))}
                      className="mt-1.5 block min-h-tap w-full rounded-md border border-muted bg-surface px-3 text-sm font-normal">
                      {list.versions.map((entry) => (
                        <option key={entry.version} value={entry.version}>{optionLabel(entry, text, language)}</option>
                      ))}
                    </select>
                  </label>
                  <label htmlFor={toId} className="block text-sm font-semibold">
                    {text.to}
                    <select id={toId} value={toVersion ?? ''} onChange={(event) => setToVersion(Number(event.target.value))}
                      className="mt-1.5 block min-h-tap w-full rounded-md border border-muted bg-surface px-3 text-sm font-normal">
                      {list.versions.map((entry) => (
                        <option key={entry.version} value={entry.version}>{optionLabel(entry, text, language)}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="mt-4">
                  {comparison.status === 'loading' && <p role="status" className={detailClass}>{text.comparing}</p>}
                  {comparison.status === 'same' && <p role="status" className={detailClass}>{text.same}</p>}
                  {comparison.status === 'error' && (
                    <div>
                      <p role="alert" className={detailClass}>{text.compareError}</p>
                      <button type="button" className={`${quietClass} mt-2 underline underline-offset-4`}
                        onClick={() => setCompareAttempt((value) => value + 1)}>{text.retry}</button>
                    </div>
                  )}
                  {comparison.status === 'ready' && <VersionDiff language={language} rows={comparison.rows} />}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </dialog>
  )
}

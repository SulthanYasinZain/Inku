import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type {
  ChapterRestored, ChapterVersionDetail, ChapterVersionList, ChapterVersionSummary,
} from '../../shared/contracts'
import { compareChapterVersions, type ComparisonBlock, type VersionComparisonRow } from '../../shared/versionComparison'
import type { Language } from '../i18n'
import { StoryApiError, type requestStoryApi } from '../library/api'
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
  restore: string
  restoreVersion: (version: number) => string
  restoreConfirm: (version: number) => string
  restoring: string
  cancel: string
  restoreBlockedUnsaved: string
  restoreBlockedReadonly: string
  restoreBlockedSync: string
  restoreBlockedOffline: string
  restoreConflict: string
  restoreMissing: string
  restoreFailed: string
  reloadVersions: string
  restored: (version: number) => string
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
    restore: 'Restore', restoreVersion: (version) => `Restore Version ${version}`,
    restoreConfirm: (version) => `Restore Version ${version} as the new current chapter? The current saved version stays in history. This replaces the saved title and text with Version ${version}; unsaved edits and conflict copies are not included.`,
    restoring: 'Restoring…', cancel: 'Cancel',
    restoreBlockedUnsaved: 'Save or discard your current edits before restoring a version.',
    restoreBlockedReadonly: 'Restoring is unavailable while this chapter is read-only.',
    restoreBlockedSync: 'Resolve the sync issue in this chapter before restoring a version.',
    restoreBlockedOffline: 'Reconnect to the internet before restoring a version.',
    restoreConflict: 'This chapter changed before the restore could run. Reload the saved versions and confirm again.',
    restoreMissing: 'That saved version or chapter is no longer available. Reload the saved versions.',
    restoreFailed: 'The restore could not be confirmed. Reload the saved versions to check the chapter before trying again.',
    reloadVersions: 'Reload versions',
    restored: (version) => `Version ${version} was restored as the new current chapter.`,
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
    restore: 'Pulihkan', restoreVersion: (version) => `Pulihkan Versi ${version}`,
    restoreConfirm: (version) => `Pulihkan Versi ${version} sebagai bab saat ini yang baru? Versi tersimpan saat ini tetap ada di riwayat. Ini mengganti judul dan teks tersimpan dengan Versi ${version}; perubahan yang belum tersimpan dan salinan konflik tidak disertakan.`,
    restoring: 'Memulihkan…', cancel: 'Batal',
    restoreBlockedUnsaved: 'Simpan atau buang perubahanmu saat ini sebelum memulihkan versi.',
    restoreBlockedReadonly: 'Pemulihan tidak tersedia saat bab ini hanya-baca.',
    restoreBlockedSync: 'Selesaikan masalah sinkronisasi bab ini sebelum memulihkan versi.',
    restoreBlockedOffline: 'Sambungkan kembali ke internet sebelum memulihkan versi.',
    restoreConflict: 'Bab berubah sebelum pemulihan dapat dijalankan. Muat ulang versi tersimpan lalu konfirmasi lagi.',
    restoreMissing: 'Versi tersimpan atau bab itu sudah tidak tersedia. Muat ulang versi tersimpan.',
    restoreFailed: 'Pemulihan tidak dapat dikonfirmasi. Muat ulang versi tersimpan untuk memeriksa bab sebelum mencoba lagi.',
    reloadVersions: 'Muat ulang versi',
    restored: (version) => `Versi ${version} dipulihkan sebagai bab saat ini yang baru.`,
  },
} satisfies Record<Language, VersionCopy>

type Request = <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
type ListState = { status: 'loading' } | { status: 'error' } |
  { status: 'ready'; currentVersion: number; versions: ChapterVersionSummary[] }
type ComparisonState = { status: 'idle' | 'loading' | 'same' | 'error' } | { status: 'ready'; rows: VersionComparisonRow[] }
export type VersionRestoreBlock = 'unsaved' | 'readonly' | 'sync' | 'offline'
type RestoreError = 'conflict' | 'missing' | 'failed'

function restoreBlockCopy(text: VersionCopy, blocked: VersionRestoreBlock) {
  switch (blocked) {
    case 'unsaved': return text.restoreBlockedUnsaved
    case 'readonly': return text.restoreBlockedReadonly
    case 'sync': return text.restoreBlockedSync
    case 'offline': return text.restoreBlockedOffline
  }
}

function restoreErrorCopy(text: VersionCopy, error: RestoreError) {
  return error === 'conflict' ? text.restoreConflict
    : error === 'missing' ? text.restoreMissing
      : text.restoreFailed
}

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

export function RestoreConfirmation({ language, target, blocked, restoring, error, cancelRef, onCancel, onConfirm, onReload }: {
  language: Language
  target: number
  blocked?: VersionRestoreBlock
  restoring: boolean
  error?: RestoreError
  cancelRef?: RefObject<HTMLButtonElement | null>
  onCancel: () => void
  onConfirm: () => void
  onReload: () => void
}) {
  const text = versionHistoryCopy[language]
  const titleId = useId()
  const blockedMessage = blocked ? restoreBlockCopy(text, blocked) : undefined
  const errorMessage = error ? restoreErrorCopy(text, error) : undefined
  return (
    <section aria-labelledby={titleId} className="mt-4 rounded-md border border-muted bg-raised p-4">
      <h3 id={titleId} className="text-base font-semibold">{text.restoreVersion(target)}</h3>
      <p className={`mt-1 ${detailClass}`}>{text.restoreConfirm(target)}</p>
      {blockedMessage && <p role="status" className={`mt-2 ${detailClass}`}>{blockedMessage}</p>}
      {errorMessage && <p role="alert" className={`mt-2 ${detailClass}`}>{errorMessage}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button ref={cancelRef} type="button" className={`${quietClass} px-3 text-sm`} disabled={restoring} onClick={onCancel}>
          {text.cancel}
        </button>
        {error ? (
          <button type="button" className={buttonClass} disabled={restoring} onClick={onReload}>
            {text.reloadVersions}
          </button>
        ) : (
          <button type="button" className={buttonClass} disabled={restoring || !!blocked} onClick={onConfirm}>
            {restoring ? text.restoring : text.restoreVersion(target)}
          </button>
        )}
      </div>
    </section>
  )
}

export function VersionHistory({ language, chapterId, trigger, request, restoreBlocked, onRestored, onClose }: {
  language: Language
  chapterId: string
  trigger: RefObject<HTMLButtonElement | null>
  request: Request
  restoreBlocked?: VersionRestoreBlock
  onRestored: (chapter: ChapterRestored) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const noteId = useId()
  const fromId = useId()
  const toId = useId()
  const cancelRestore = useRef<HTMLButtonElement>(null)
  const restoreOpener = useRef<HTMLButtonElement>(null)
  const returnRestoreFocus = useRef(false)
  const restoreFlight = useRef<AbortController | null>(null)
  const text = versionHistoryCopy[language]
  const [attempt, setAttempt] = useState(0)
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [fromVersion, setFromVersion] = useState<number>()
  const [toVersion, setToVersion] = useState<number>()
  const [compareAttempt, setCompareAttempt] = useState(0)
  const [comparison, setComparison] = useState<ComparisonState>({ status: 'idle' })
  const [restoreTarget, setRestoreTarget] = useState<number>()
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState<RestoreError>()

  useLayoutEffect(() => {
    const element = dialog.current!
    function suppressSave(event: KeyboardEvent) {
      // Save stays outside this modal; restoring has its own explicit confirmation.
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
    restoreFlight.current?.abort()
    restoreFlight.current = null
    returnRestoreFocus.current = false
    setList({ status: 'loading' })
    setFromVersion(undefined)
    setToVersion(undefined)
    setComparison({ status: 'idle' })
    setRestoreTarget(undefined)
    setRestoring(false)
    setRestoreError(undefined)
    request<ChapterVersionList>(`/api/chapters/${encodeURIComponent(chapterId)}/versions`, {
      signal: controller.signal, cache: 'no-store',
    }).then((data) => {
      if (controller.signal.aborted) return
      setList({ status: 'ready', currentVersion: data.currentVersion, versions: data.versions })
      const current = data.versions.find((entry) => entry.version === data.currentVersion)
        ?? data.versions.find((entry) => entry.current) ?? data.versions[0]
      const previous = data.versions.find((entry) => entry.version !== current?.version) ?? current
      if (current && previous) {
        setFromVersion(previous.version)
        setToVersion(current.version)
      }
    }, () => {
      if (!controller.signal.aborted) setList({ status: 'error' })
    })
    return () => {
      controller.abort()
      restoreFlight.current?.abort()
      restoreFlight.current = null
    }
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

  useLayoutEffect(() => {
    if (restoreTarget !== undefined) {
      cancelRestore.current?.focus()
      return
    }
    if (!returnRestoreFocus.current) return
    returnRestoreFocus.current = false
    const opener = restoreOpener.current
    if (opener?.isConnected && !opener.disabled) opener.focus()
  }, [restoreTarget])

  function openRestore(version: number, opener: HTMLButtonElement) {
    if (restoring || restoreBlocked) return
    restoreOpener.current = opener
    returnRestoreFocus.current = true
    setRestoreError(undefined)
    setRestoreTarget(version)
  }

  function closeRestore() {
    if (restoring) return
    returnRestoreFocus.current = true
    setRestoreError(undefined)
    setRestoreTarget(undefined)
  }

  function reloadVersions() {
    returnRestoreFocus.current = false
    setRestoreTarget(undefined)
    setRestoring(false)
    setRestoreError(undefined)
    setAttempt((value) => value + 1)
    heading.current?.focus()
  }

  async function confirmRestore() {
    if (restoring || restoreBlocked || restoreTarget === undefined || list.status !== 'ready') return
    const target = restoreTarget
    const controller = new AbortController()
    restoreFlight.current?.abort()
    restoreFlight.current = controller
    setRestoring(true)
    setRestoreError(undefined)
    try {
      const restored = await request<ChapterRestored>(
        `/api/chapters/${encodeURIComponent(chapterId)}/versions/${target}/restore`,
        { method: 'POST', body: { version: list.currentVersion }, signal: controller.signal },
      )
      if (controller.signal.aborted) return
      restoreFlight.current = null
      returnRestoreFocus.current = false
      setRestoring(false)
      setRestoreTarget(undefined)
      onRestored(restored)
    } catch (error) {
      if (controller.signal.aborted) return
      restoreFlight.current = null
      setRestoring(false)
      setRestoreError(error instanceof StoryApiError && error.status === 409 ? 'conflict'
        : error instanceof StoryApiError && error.status === 404 ? 'missing' : 'failed')
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={noteId}
      className="m-auto max-h-[calc(100dvh-2.5rem)] w-[calc(100%-2.5rem)] max-w-5xl overflow-auto rounded-lg border border-hairline bg-surface p-6 text-ink shadow-[0_12px_32px_#1c19171f] backdrop:bg-ink/30"
      onCancel={(event) => { event.preventDefault(); if (!restoring) onClose() }}>
      <div className="flex items-start justify-between gap-4">
        <h2 ref={heading} tabIndex={-1} id={titleId} className="font-serif text-2xl leading-heading tracking-heading">
          {text.title}
        </h2>
        <button type="button" className={`${quietClass} px-3 text-sm`} disabled={restoring} onClick={onClose}>{text.close}</button>
      </div>
      <p id={noteId} className={`mt-2 ${detailClass}`}>{text.note}</p>
      {restoreTarget !== undefined && (
        <RestoreConfirmation language={language} target={restoreTarget} blocked={restoreBlocked}
          restoring={restoring} error={restoreError} cancelRef={cancelRestore}
          onCancel={closeRestore} onConfirm={() => void confirmRestore()} onReload={reloadVersions} />
      )}
      {restoreTarget === undefined && restoreBlocked && list.status === 'ready'
        && list.versions.some((entry) => !entry.current) && (
          <p role="status" className={`mt-3 ${detailClass}`}>{restoreBlockCopy(text, restoreBlocked)}</p>
        )}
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
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-tiny text-secondary-ink">
                    <span>{formatWhen(entry.updatedAt, language)}</span>
                    {!entry.current && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button type="button"
                          className="underline underline-offset-4 enabled:hover:text-ink disabled:cursor-not-allowed disabled:text-muted disabled:no-underline"
                          disabled={restoring || !!restoreBlocked}
                          aria-label={text.restoreVersion(entry.version)}
                          onClick={(event) => openRestore(entry.version, event.currentTarget)}>
                          {text.restore}
                        </button>
                      </>
                    )}
                  </div>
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

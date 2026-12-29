import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ContinuationConfig } from '../editor/ContinuationReview'
import { EditorDialog } from '../editor/EditorDialog'
import type { Language } from '../i18n'
import { StoryApiError, type requestStoryApi } from '../library/api'
import { SUMMARY_LIMIT, type SummaryProposal, type SummaryState } from '../../shared/summaries'
import { buttonClass, detailClass, quietClass } from '../ui'

export { SUMMARY_LIMIT, type SummaryProposal, type SummaryState }

type SummaryIssue =
  | 'loadError' | 'offline' | 'session' | 'stale' | 'sync' | 'conflict' | 'missing' | 'quota' | 'unavailable' | 'failed'

class SummaryGuardError extends Error {
  constructor(readonly issue: SummaryIssue) {
    super(issue)
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function count(value: number, minimum = 0): boolean {
  return Number.isSafeInteger(value) && value >= minimum
}

function hasInvalidText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0) return true
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

function boundedText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && Array.from(value).length <= limit && !hasInvalidText(value)
}

const sourcePattern = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,255}$/

/** Validate a saved summary response; unknown or over-limit text is never adopted silently. */
export function readSummaryState(value: unknown): SummaryState {
  if (!record(value)) throw new Error('Invalid summary response')
  const { version, text, source, stale, included, total } = value
  if (
    typeof version !== 'number' || !count(version) ||
    !boundedText(text, SUMMARY_LIMIT) ||
    typeof source !== 'string' || !sourcePattern.test(source) ||
    typeof stale !== 'boolean' ||
    typeof included !== 'number' || !count(included) ||
    typeof total !== 'number' || !count(total)
  ) throw new Error('Invalid summary response')
  return { version, text, source, stale, included, total }
}

/** Validate an AI draft response. Nothing in it is saved until the writer approves it with PUT. */
export function readSummaryProposal(value: unknown): SummaryProposal {
  if (!record(value)) throw new Error('Invalid summary draft')
  const { version, source, text, partial, included, total } = value
  if (
    typeof version !== 'number' || !count(version) ||
    typeof source !== 'string' || !sourcePattern.test(source) ||
    !boundedText(text, SUMMARY_LIMIT) ||
    typeof partial !== 'boolean' ||
    typeof included !== 'number' || !count(included) ||
    typeof total !== 'number' || !count(total)
  ) throw new Error('Invalid summary draft')
  return { version, source, text, partial, included, total }
}

export const summaryEditorCopy = {
  en: {
    chapterTitle: 'Chapter summary',
    volumeTitle: 'Volume summary',
    label: 'Summary',
    hint: 'Up to the limit shown. Saving a summary does not change the manuscript.',
    empty: 'No summary yet. Write one here or draft one with AI.',
    loading: 'Loading summary…',
    loadError: 'Could not load the saved summary.',
    retry: 'Try again',
    reload: 'Reload saved summary',
    chapterStale: 'This summary may be outdated because the chapter has changed since it was saved.',
    volumeStale: 'This summary may be outdated because the saved chapter summaries in this volume have changed since it was saved.',
    coverage: (included: number, total: number) => `Based on ${included} of ${total} saved chapter summaries.`,
    partial: 'Only part of the source was included in this AI draft.',
    emptyDraft: 'AI returned no draft text. Reject this draft or write in the draft box.',
    chapterDisclosure: 'AI drafting is optional. When you request a draft, Inku sends bounded excerpts from the saved chapter to Cloudflare Workers AI and uses your daily AI allowance. A draft is not saved until you save it as the summary.',
    volumeDisclosure: 'AI drafting is optional. When you request a draft, Inku uses only the saved chapter summaries in this volume, sends them to Cloudflare Workers AI, and uses your daily AI allowance. A draft is not saved until you save it as the summary.',
    privacy: 'Privacy (opens in a new tab)',
    draft: 'Draft with AI',
    drafting: 'Drafting with AI…',
    draftTitle: 'AI draft',
    draftLabel: 'AI draft text',
    approveDraft: 'Save draft as summary',
    rejectDraft: 'Reject draft',
    save: 'Save summary',
    saving: 'Saving summary…',
    saved: 'Summary saved.',
    clear: 'Clear summary',
    clearConfirm: 'Clear the saved summary? The summary text will be cleared only after you confirm, and the manuscript will not change.',
    keepEditing: 'Keep editing',
    discard: 'Discard changes',
    discardConfirm: 'Discard unsaved changes? The saved summary will not change.',
    discardDraft: 'Discard unsaved changes and the AI draft? The saved summary will not change.',
    close: 'Close',
    tooLong: (limit: string) => `Use no more than ${limit} characters.`,
    issues: {
      offline: 'You’re offline. Reconnect before drafting or saving. Your text is still here.',
      session: 'Your session has ended or changed. Sign in again with the same account, then try again. Your text is still here.',
      stale: 'The chapter or summary source changed while this dialog was open. Your text is still here. Save or draft again from the current version.',
      sync: 'This chapter hasn’t been saved to your account yet. Save the chapter first, then try again. Your summary text is still here.',
      conflict: 'This summary changed elsewhere. Your text is still here. Reloading the saved summary will keep your text as unsaved changes against the latest version.',
      missing: 'This chapter or volume is no longer available. Close this dialog and reopen the story. Your text is still here.',
      quota: 'The AI limit for today has been reached, or too many AI requests were made. Try again later. Your text hasn’t changed.',
      unavailable: 'AI drafting is currently unavailable. You can still write and save a summary manually.',
      failed: 'Could not complete this request. Your text is still here. Try again.',
    },
  },
  id: {
    chapterTitle: 'Ringkasan bab',
    volumeTitle: 'Ringkasan volume',
    label: 'Ringkasan',
    hint: 'Maksimal sesuai batas yang ditampilkan. Menyimpan ringkasan tidak mengubah naskah.',
    empty: 'Belum ada ringkasan. Tulis di sini atau buat draf dengan AI.',
    loading: 'Memuat ringkasan…',
    loadError: 'Ringkasan tersimpan tidak dapat dimuat.',
    retry: 'Coba lagi',
    reload: 'Muat ulang ringkasan tersimpan',
    chapterStale: 'Ringkasan ini mungkin kedaluwarsa karena bab berubah sejak ringkasan disimpan.',
    volumeStale: 'Ringkasan ini mungkin kedaluwarsa karena ringkasan bab tersimpan dalam volume ini berubah sejak ringkasan disimpan.',
    coverage: (included: number, total: number) => `Berdasarkan ${included} dari ${total} ringkasan bab tersimpan.`,
    partial: 'Hanya sebagian sumber yang disertakan dalam draf AI ini.',
    emptyDraft: 'AI tidak mengembalikan teks draf. Tolak draf ini atau tulis di kotak draf.',
    chapterDisclosure: 'Pembuatan draf AI bersifat opsional. Saat kamu meminta draf, Inku mengirim cuplikan terbatas dari bab tersimpan ke Cloudflare Workers AI dan memakai jatah AI harianmu. Draf tidak disimpan sampai kamu menyimpannya sebagai ringkasan.',
    volumeDisclosure: 'Pembuatan draf AI bersifat opsional. Saat kamu meminta draf, Inku hanya memakai ringkasan bab tersimpan dalam volume ini, mengirimkannya ke Cloudflare Workers AI, dan memakai jatah AI harianmu. Draf tidak disimpan sampai kamu menyimpannya sebagai ringkasan.',
    privacy: 'Privasi (dibuka di tab baru)',
    draft: 'Buat draf dengan AI',
    drafting: 'Membuat draf dengan AI…',
    draftTitle: 'Draf AI',
    draftLabel: 'Teks draf AI',
    approveDraft: 'Simpan draf sebagai ringkasan',
    rejectDraft: 'Tolak draf',
    save: 'Simpan ringkasan',
    saving: 'Menyimpan ringkasan…',
    saved: 'Ringkasan disimpan.',
    clear: 'Kosongkan ringkasan',
    clearConfirm: 'Kosongkan ringkasan tersimpan? Teks ringkasan akan dikosongkan hanya setelah kamu mengonfirmasi, dan naskah tidak akan berubah.',
    keepEditing: 'Tetap menyunting',
    discard: 'Buang perubahan',
    discardConfirm: 'Buang perubahan yang belum disimpan? Ringkasan tersimpan tidak akan berubah.',
    discardDraft: 'Buang perubahan yang belum disimpan dan draf AI? Ringkasan tersimpan tidak akan berubah.',
    close: 'Tutup',
    tooLong: (limit: string) => `Gunakan paling banyak ${limit} karakter.`,
    issues: {
      offline: 'Kamu sedang luring. Sambungkan kembali sebelum membuat draf atau menyimpan. Teks kamu masih ada di sini.',
      session: 'Sesimu berakhir atau berubah. Masuk lagi dengan akun yang sama, lalu coba lagi. Teks kamu masih ada di sini.',
      stale: 'Bab atau sumber ringkasan berubah saat dialog ini terbuka. Teks kamu masih ada di sini. Simpan atau buat draf lagi dari versi terkini.',
      sync: 'Bab ini belum tersimpan ke akun. Simpan bab terlebih dahulu, lalu coba lagi. Teks ringkasan kamu masih ada di sini.',
      conflict: 'Ringkasan ini berubah di tempat lain. Teks kamu masih ada di sini. Memuat ulang ringkasan tersimpan akan mempertahankan teks kamu sebagai perubahan yang belum disimpan terhadap versi terbaru.',
      missing: 'Bab atau volume ini tidak lagi tersedia. Tutup dialog ini dan buka kembali cerita. Teks kamu masih ada di sini.',
      quota: 'Batas AI hari ini tercapai, atau terlalu banyak permintaan AI. Coba lagi nanti. Teks kamu tidak berubah.',
      unavailable: 'Pembuatan draf AI sedang tidak tersedia. Kamu tetap bisa menulis dan menyimpan ringkasan secara manual.',
      failed: 'Permintaan ini tidak dapat diselesaikan. Teks kamu masih ada di sini. Coba lagi.',
    },
  },
} satisfies Record<Language, object>

type Work = 'load' | 'draft' | 'save'
type Draft = { proposal: SummaryProposal; basedOnVersion: number; basedOnSource: string; chapterVersion: number }
type DiscardMode = 'close' | 'restore'

const quiet = `${quietClass} px-3 text-sm`
const fieldClass =
  'block min-h-tap w-full min-w-0 resize-y rounded-md border border-muted bg-surface px-3 py-2 font-serif text-base leading-relaxed text-ink disabled:bg-raised'

export function SummaryEditor({ kind, config, request, locked }: {
  kind: 'chapter' | 'volume'
  config: ContinuationConfig
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  locked: boolean
}) {
  const { sync, userId, sessionId, storyId, volumeId, language, isCurrent } = config
  const text = summaryEditorCopy[language]
  const title = kind === 'chapter' ? text.chapterTitle : text.volumeTitle
  const locale = language === 'id' ? 'id' : 'en'
  const limitLabel = SUMMARY_LIMIT.toLocaleString(locale)

  const trigger = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const summaryInput = useRef<HTMLTextAreaElement>(null)
  const draftHeading = useRef<HTMLHeadingElement>(null)
  const clearKeep = useRef<HTMLButtonElement>(null)
  const discardKeep = useRef<HTMLButtonElement>(null)
  const scope = useRef<AbortController | null>(null)
  const task = useRef<AbortController | null>(null)
  const savedRef = useRef<SummaryState | undefined>(undefined)
  const capture = useRef<{ editSeq: number; version: number } | undefined>(undefined)
  const lockedRef = useRef(locked)
  const issueRef = useRef<SummaryIssue | undefined>(undefined)
  const returnFocus = useRef(false)

  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<SummaryState>()
  const [value, setValue] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [draftText, setDraftText] = useState('')
  const [work, setWork] = useState<Work>()
  const [issue, setIssue] = useState<SummaryIssue>()
  const [notice, setNotice] = useState<'saved'>()
  const [clearConfirm, setClearConfirm] = useState(false)
  const [discardMode, setDiscardMode] = useState<DiscardMode>()
  const [offline, setOffline] = useState(sync.state.offline)

  const textId = useId()
  const hintId = useId()
  const errorId = useId()
  const draftId = useId()
  const draftErrorId = useId()
  const draftHeadingId = useId()

  const valueCount = Array.from(value.trim()).length
  const draftCount = Array.from(draftText.trim()).length
  const overLimit = valueCount > SUMMARY_LIMIT
  const draftOverLimit = draftCount > SUMMARY_LIMIT
  const dirty = !!saved && value !== saved.text
  const hasUnsaved = dirty || !!draft
  const blocked = issue === 'conflict' || issue === 'missing' || issue === 'session'
  const confirming = clearConfirm || !!discardMode
  const coverage = saved && kind === 'volume' && saved.total > 0 && saved.included < saved.total
    ? text.coverage(saved.included, saved.total)
    : undefined
  const draftPartial = draft && (draft.proposal.partial || draft.proposal.included < draft.proposal.total)
    ? text.partial
    : undefined

  useLayoutEffect(() => {
    lockedRef.current = locked
    issueRef.current = issue
  })

  useLayoutEffect(() => {
    scope.current?.abort()
    task.current?.abort()
    scope.current = null
    task.current = null
    savedRef.current = undefined
    capture.current = undefined
    setOpen(false)
    setSaved(undefined)
    setValue('')
    setDraft(undefined)
    setDraftText('')
    setWork(undefined)
    setIssue(undefined)
    setNotice(undefined)
    setClearConfirm(false)
    setDiscardMode(undefined)
    return () => {
      scope.current?.abort()
      task.current?.abort()
      scope.current = null
      task.current = null
    }
  }, [kind, sync, userId, sessionId, storyId, volumeId, language, locked])

  useLayoutEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false
      trigger.current?.focus()
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const dialog = form.current?.closest('dialog')
    if (!dialog) return
    function suppressSave(event: KeyboardEvent) {
      // Ctrl+S stays inside this dialog: it must not reach the chapter save
      // shortcut or the browser's save dialog, and it never saves implicitly.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    dialog.addEventListener('keydown', suppressSave, true)
    return () => dialog.removeEventListener('keydown', suppressSave, true)
  }, [open])

  useLayoutEffect(() => {
    function check() {
      setOffline(sync.state.offline)
      if (!scope.current || scope.current.signal.aborted) return
      const snapshot = sync.continuationSnapshot
      if (!isCurrent() || !snapshot.available || sync.state.issue === 'session') {
        setIssue('session')
        task.current?.abort()
      } else if (issueRef.current === 'session') {
        setIssue(undefined)
      } else if (kind === 'chapter' && capture.current && snapshot.editSeq !== capture.current.editSeq) {
        // The chapter moved under this dialog. Keep the typed text; block
        // further generation/saving until the writer acts from current state.
        setIssue('stale')
        task.current?.abort()
      }
    }
    check()
    return sync.watchContinuation(check)
  }, [sync, isCurrent, kind])

  useEffect(() => {
    if (!open || !hasUnsaved) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [open, hasUnsaved])

  useLayoutEffect(() => { if (open && saved) summaryInput.current?.focus() }, [open, saved])
  useLayoutEffect(() => { if (clearConfirm) clearKeep.current?.focus() }, [clearConfirm])
  useLayoutEffect(() => { if (discardMode) discardKeep.current?.focus() }, [discardMode])
  useLayoutEffect(() => { if (draft) draftHeading.current?.focus() }, [draft])

  function summaryPath() {
    return kind === 'chapter'
      ? `/api/chapters/${encodeURIComponent(sync.chapterId)}/summary`
      : `/api/volumes/${encodeURIComponent(volumeId)}/summary`
  }

  function guardCurrent(signal: AbortSignal) {
    signal.throwIfAborted()
    if (lockedRef.current || !isCurrent() || scope.current?.signal.aborted) {
      throw new SummaryGuardError(isCurrent() ? 'stale' : 'session')
    }
  }

  function issueOf(error: unknown): SummaryIssue {
    if (error instanceof SummaryGuardError) return error.issue
    if (error instanceof StoryApiError) {
      if (error.status === 401 || (error.status === 403 && error.code !== 'FORBIDDEN_ORIGIN')) return 'session'
      if (error.status === 404) return 'missing'
      if (error.status === 409) return 'conflict'
      if (error.status === 429) return 'quota'
      if (error.status === 503) return 'unavailable'
      return 'failed'
    }
    if (sync.state.offline) return 'offline'
    return 'failed'
  }

  function loadIssueOf(error: unknown): SummaryIssue {
    const mapped = issueOf(error)
    if (mapped === 'session' || mapped === 'offline' || mapped === 'missing') return mapped
    return 'loadError'
  }

  function applySaved(next: SummaryState) {
    savedRef.current = next
    setSaved(next)
  }

  async function runWork(kindWork: Work, job: (signal: AbortSignal) => Promise<void>) {
    const current = scope.current
    if (!current || current.signal.aborted || task.current) return
    const controller = new AbortController()
    task.current = controller
    const signal = AbortSignal.any([current.signal, controller.signal])
    setWork(kindWork)
    setIssue(undefined)
    setNotice(undefined)
    try {
      guardCurrent(signal)
      await job(signal)
    } catch (error) {
      if (signal.aborted || scope.current !== current) return
      setIssue(kindWork === 'load' ? loadIssueOf(error) : issueOf(error))
    } finally {
      if (task.current === controller) {
        task.current = null
        if (scope.current === current && !current.signal.aborted) setWork(undefined)
      }
    }
  }

  function requireChapterSnapshot(expected: { editSeq: number; version: number }) {
    const snapshot = sync.continuationSnapshot
    if (snapshot.editSeq !== expected.editSeq || snapshot.version !== expected.version || !snapshot.available) {
      throw new SummaryGuardError(!snapshot.available ? 'session' : 'stale')
    }
  }

  async function requireCleanChapter(signal: AbortSignal) {
    if (!isCurrent() || lockedRef.current) throw new SummaryGuardError(isCurrent() ? 'stale' : 'session')
    if (sync.state.offline) throw new SummaryGuardError('offline')
    const before = sync.continuationSnapshot
    if (!before.available || sync.state.issue === 'session') throw new SummaryGuardError('session')
    const savedChapter = await sync.flush()
    signal.throwIfAborted()
    guardCurrent(signal)
    const after = sync.continuationSnapshot
    const stateAfter = sync.state
    if (after.editSeq !== before.editSeq) throw new SummaryGuardError('stale')
    if (
      !savedChapter || stateAfter.dirty || stateAfter.saving || stateAfter.issue ||
      !after.available || after.acknowledgedEditSeq !== after.editSeq
    ) throw new SummaryGuardError(stateAfter.issue === 'session' ? 'session' : 'sync')
    capture.current = { editSeq: after.editSeq, version: after.version }
    return after
  }

  function requireSavedVersion(expected: { version: number; source: string }) {
    const current = savedRef.current
    if (!current || current.version !== expected.version || current.source !== expected.source) {
      throw new SummaryGuardError('stale')
    }
    return current
  }

  async function fetchSaved(signal: AbortSignal) {
    const raw = await request<unknown>(summaryPath(), { signal, cache: 'no-store' })
    signal.throwIfAborted()
    guardCurrent(signal)
    return readSummaryState(raw)
  }

  function loadSaved(reload = false) {
    void runWork('load', async (signal) => {
      const fresh = await fetchSaved(signal)
      signal.throwIfAborted()
      guardCurrent(signal)
      applySaved(fresh)
      if (reload) {
        // Keep the writer's text as unsaved changes against the latest saved
        // version; a draft made from the old version no longer applies.
        setDraft(undefined)
        setDraftText('')
      } else {
        setValue(fresh.text)
        summaryInput.current?.focus()
      }
    })
  }

  function openEditor() {
    if (scope.current || locked || !isCurrent()) return
    scope.current = new AbortController()
    const snapshot = sync.continuationSnapshot
    capture.current = { editSeq: snapshot.editSeq, version: snapshot.version }
    savedRef.current = undefined
    setSaved(undefined)
    setValue('')
    setDraft(undefined)
    setDraftText('')
    setIssue(undefined)
    setNotice(undefined)
    setClearConfirm(false)
    setDiscardMode(undefined)
    setWork(undefined)
    setOpen(true)
    loadSaved()
  }

  function closeNow() {
    scope.current?.abort()
    task.current?.abort()
    scope.current = null
    task.current = null
    returnFocus.current = true
    setOpen(false)
    setWork(undefined)
    setClearConfirm(false)
    setDiscardMode(undefined)
  }

  function requestClose() {
    if (work) return
    if (clearConfirm) {
      setClearConfirm(false)
      summaryInput.current?.focus()
      return
    }
    if (discardMode) {
      setDiscardMode(undefined)
      summaryInput.current?.focus()
      return
    }
    if (hasUnsaved) {
      setDiscardMode('close')
      return
    }
    closeNow()
  }

  function confirmDiscard() {
    const mode = discardMode
    setDiscardMode(undefined)
    if (mode === 'restore' && saved) {
      setValue(saved.text)
      setNotice(undefined)
      summaryInput.current?.focus()
      return
    }
    closeNow()
  }

  async function putSavedText(nextText: string) {
    await runWork('save', async (signal) => {
      const snapshot = await requireCleanChapter(signal)
      // Flushing may have saved the chapter and moved its version (or the
      // volume fingerprint), so re-read the saved summary before writing.
      // The writer's buffer is untouched and stays unsaved against the
      // fresh baseline until the PUT below succeeds.
      const expected = await fetchSaved(signal)
      signal.throwIfAborted()
      guardCurrent(signal)
      requireChapterSnapshot({ editSeq: snapshot.editSeq, version: snapshot.version })
      applySaved(expected)
      const raw = await request<unknown>(summaryPath(), {
        method: 'PUT',
        body: { version: expected.version, source: expected.source, text: nextText },
        signal,
      })
      signal.throwIfAborted()
      guardCurrent(signal)
      requireChapterSnapshot({ editSeq: snapshot.editSeq, version: snapshot.version })
      const fresh = readSummaryState(raw)
      applySaved(fresh)
      setValue(fresh.text)
      setNotice('saved')
    })
  }

  async function approveDraftText(currentDraft: Draft, nextText: string) {
    await runWork('save', async (signal) => {
      const snapshot = await requireCleanChapter(signal)
      const expected = await fetchSaved(signal)
      signal.throwIfAborted()
      guardCurrent(signal)
      requireChapterSnapshot({ editSeq: snapshot.editSeq, version: snapshot.version })
      applySaved(expected)
      if (
        snapshot.version !== currentDraft.chapterVersion ||
        expected.version !== currentDraft.basedOnVersion ||
        expected.source !== currentDraft.basedOnSource
      ) throw new SummaryGuardError('stale')
      const raw = await request<unknown>(summaryPath(), {
        method: 'PUT',
        body: { version: currentDraft.proposal.version, source: currentDraft.proposal.source, text: nextText },
        signal,
      })
      signal.throwIfAborted()
      guardCurrent(signal)
      requireChapterSnapshot({ editSeq: snapshot.editSeq, version: snapshot.version })
      const fresh = readSummaryState(raw)
      applySaved(fresh)
      setValue(fresh.text)
      setDraft(undefined)
      setDraftText('')
      setNotice('saved')
    })
  }

  function saveSummary() {
    if (work || !saved || blocked || confirming || offline) return
    if (overLimit) {
      summaryInput.current?.focus()
      return
    }
    if (!value.trim()) {
      if (!saved.text.trim() || !dirty) return
      setClearConfirm(true)
      return
    }
    if (!dirty) return
    void putSavedText(value)
  }

  function confirmClear() {
    const current = savedRef.current
    if (!current || work || blocked || offline) return
    setClearConfirm(false)
    void putSavedText('')
  }

  async function draftWithAi() {
    if (work || !saved || blocked || confirming || offline) return
    const expected = { version: saved.version, source: saved.source }
    await runWork('draft', async (signal) => {
      const snapshot = await requireCleanChapter(signal)
      requireSavedVersion(expected)
      const raw = await request<unknown>(summaryPath(), {
        method: 'POST',
        body: { version: expected.version, source: expected.source, language },
        signal,
      })
      signal.throwIfAborted()
      guardCurrent(signal)
      requireChapterSnapshot({ editSeq: snapshot.editSeq, version: snapshot.version })
      requireSavedVersion(expected)
      const proposal = readSummaryProposal(raw)
      setDraft({ proposal, basedOnVersion: expected.version, basedOnSource: expected.source, chapterVersion: snapshot.version })
      setDraftText(proposal.text)
    })
  }

  function approveDraft() {
    if (work || !draft || blocked || confirming || offline) return
    if (!draftText.trim() || draftOverLimit) return
    const current = savedRef.current
    if (!current || current.version !== draft.basedOnVersion || current.source !== draft.basedOnSource) {
      setIssue('stale')
      return
    }
    void approveDraftText(draft, draftText)
  }

  function rejectDraft() {
    if (work) return
    setDraft(undefined)
    setDraftText('')
    if (issue === 'quota' || issue === 'unavailable' || issue === 'failed' || issue === 'stale') setIssue(undefined)
    summaryInput.current?.focus()
  }

  const issueMessage = issue && issue !== 'loadError' ? text.issues[issue] : undefined

  return (
    <>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open}
        className={`${quietClass} px-2 font-sans text-sm`} disabled={locked}
        onMouseDown={(event) => { if (event.button === 0) event.preventDefault() }}
        onClick={openEditor}>
        {title}
      </button>
      {open && <EditorDialog title={title} locked={!!work} onClose={requestClose}>
        <form ref={form} className="mt-4 min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); saveSummary() }}>
          {saved?.stale && <p role="status" className={detailClass}>{kind === 'chapter' ? text.chapterStale : text.volumeStale}</p>}
          {coverage && <p role="status" className={detailClass}>{coverage}</p>}
          {work === 'load' && <p role="status" className={detailClass}>{text.loading}</p>}
          {issue === 'loadError' && <p role="alert" className={detailClass}>{text.loadError}</p>}
          {issueMessage && <p role="alert" className={detailClass}>{issueMessage}</p>}
          {!saved && !work && issue !== 'missing' && <button type="button" className={quiet} disabled={offline}
            onClick={() => loadSaved()}>{text.retry}</button>}
          {issue === 'conflict' && <button type="button" className={quiet} disabled={!!work || offline}
            onClick={() => loadSaved(true)}>{text.reload}</button>}

          <label htmlFor={textId} className="grid min-w-0 gap-1 text-sm font-semibold">
            <span className="flex flex-wrap items-baseline justify-between gap-2">
              <span>{text.label}</span>
              <span aria-hidden="true" className={`text-xs font-normal ${overLimit ? 'text-[#7f1d1d]' : 'text-muted'}`}>
                {valueCount.toLocaleString(locale)} / {limitLabel}
              </span>
            </span>
            <textarea ref={summaryInput} id={textId} data-initial-focus value={value} dir="auto" rows={6}
              className={fieldClass}
              disabled={!!work || !saved || issue === 'missing'}
              aria-invalid={overLimit || undefined}
              aria-describedby={[hintId, overLimit ? errorId : undefined].join(' ')}
              onChange={(event) => {
                setValue(event.target.value)
                setNotice(undefined)
                setIssue((current) => current === 'stale' ? undefined : current)
                if (clearConfirm && event.target.value.trim()) setClearConfirm(false)
              }} />
          </label>
          <p id={hintId} className={detailClass}>{text.hint}</p>
          {overLimit && <p id={errorId} role="alert" className={detailClass}>{text.tooLong(limitLabel)}</p>}
          {saved && !saved.text.trim() && !value.trim() && <p role="status" className={detailClass}>{text.empty}</p>}
          {notice === 'saved' && <p role="status" className={detailClass}>{text.saved}</p>}
          {offline && issue !== 'offline' && <p role="status" className={detailClass}>{text.issues.offline}</p>}

          <div className="min-w-0">
            <p className={detailClass}>{kind === 'chapter' ? text.chapterDisclosure : text.volumeDisclosure}</p>
            <a href="/privacy" target="_blank" rel="noopener noreferrer"
              className={`${quiet} -ms-3 mt-1 underline underline-offset-4`}>{text.privacy}</a>
          </div>

          {draft && <section aria-labelledby={draftHeadingId} className="min-w-0 space-y-3 border-t border-hairline pt-4">
            <h3 ref={draftHeading} tabIndex={-1} id={draftHeadingId} className="text-base font-semibold">{text.draftTitle}</h3>
            {draftPartial && <p role="status" className={detailClass}>{draftPartial}</p>}
            {!draftText.trim() && <p role="status" className={detailClass}>{text.emptyDraft}</p>}
            <label htmlFor={draftId} className="grid min-w-0 gap-1 text-sm font-semibold">
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span>{text.draftLabel}</span>
                <span aria-hidden="true" className={`text-xs font-normal ${draftOverLimit ? 'text-[#7f1d1d]' : 'text-muted'}`}>
                  {draftCount.toLocaleString(locale)} / {limitLabel}
                </span>
              </span>
              <textarea id={draftId} value={draftText} dir="auto" rows={4} className={fieldClass}
                disabled={!!work || issue === 'missing'}
                aria-invalid={draftOverLimit || undefined}
                aria-describedby={draftOverLimit ? draftErrorId : undefined}
                onChange={(event) => setDraftText(event.target.value)} />
            </label>
            {draftOverLimit && <p id={draftErrorId} role="alert" className={detailClass}>{text.tooLong(limitLabel)}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={quiet} disabled={!!work}
                onClick={rejectDraft}>{text.rejectDraft}</button>
              <button type="button" className={buttonClass} disabled={!!work || blocked || offline || !draftText.trim() || draftOverLimit}
                onClick={approveDraft}>{work === 'save' ? text.saving : text.approveDraft}</button>
            </div>
          </section>}

          {clearConfirm && <div role="alert" className="min-w-0 space-y-3 border-t border-hairline pt-4">
            <p className="text-sm text-secondary-ink">{text.clearConfirm}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button ref={clearKeep} type="button" className={quiet}
                onClick={() => { setClearConfirm(false); summaryInput.current?.focus() }}>{text.keepEditing}</button>
              <button type="button" className={buttonClass} disabled={!!work || blocked || offline}
                onClick={confirmClear}>{text.clear}</button>
            </div>
          </div>}

          {discardMode && <div role="alert" className="min-w-0 space-y-3 border-t border-hairline pt-4">
            <p className="text-sm text-secondary-ink">
              {discardMode === 'close' && draft ? text.discardDraft : text.discardConfirm}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button ref={discardKeep} type="button" className={quiet}
                onClick={() => { setDiscardMode(undefined); summaryInput.current?.focus() }}>{text.keepEditing}</button>
              <button type="button" className={buttonClass} onClick={confirmDiscard}>{text.discard}</button>
            </div>
          </div>}

          <div className="flex flex-wrap justify-end gap-2 border-t border-hairline pt-4">
            {dirty && <button type="button" className={quiet} disabled={!!work || confirming}
              onClick={() => setDiscardMode('restore')}>{text.discard}</button>}
            {!!saved?.text.trim() && <button type="button" className={quiet} disabled={!!work || blocked || confirming}
              onClick={() => setClearConfirm(true)}>{text.clear}</button>}
            <button type="button" className={quiet} disabled={!!work || !saved || blocked || confirming || offline}
              onClick={() => void draftWithAi()}>{work === 'draft' ? text.drafting : text.draft}</button>
            <button type="button" className={quiet} disabled={!!work}
              onClick={requestClose}>{text.close}</button>
            <button type="submit" className={buttonClass}
              disabled={!!work || !saved || !dirty || blocked || confirming || offline || overLimit}>
              {work === 'save' ? text.saving : text.save}
            </button>
          </div>
          <p role="status" className="sr-only">{work === 'draft' ? text.drafting : work === 'save' ? text.saving : ''}</p>
        </form>
      </EditorDialog>}
    </>
  )
}
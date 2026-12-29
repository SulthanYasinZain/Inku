import { useLayoutEffect, useRef, useState } from 'react'
import {
  DECK_NAME_LIMIT, DECK_SUMMARY_LIMIT, isDeckKind, parseDeckDraft,
  type DeckDraft, type DeckEntry, type DeckKind,
} from '../../shared/decks'
import { EXTRACTION_CANDIDATE_LIMIT, type ExtractionResult } from '../../shared/extraction'
import type { ContinuationConfig } from '../editor/ContinuationReview'
import { ContinuationError, requireEdition } from '../editor/continuation'
import { EditorDialog } from '../editor/EditorDialog'
import { storiesApi, StoryApiError, type requestStoryApi } from '../library/api'
import { buttonClass, detailClass, quietClass } from '../ui'
import { DeckProfile, deckKinds } from './DeckProfile'

type Request = <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>

export type EntityCandidate = { kind: DeckKind; name: string; summary: string; quote: string }
export type ReviewedExtraction = { version: number; partial: boolean; candidates: EntityCandidate[] }
export type ApproveResponse = { entry: DeckEntry } | { duplicate: DeckEntry }
export type EntityReviewIssue =
  | 'offline' | 'sync' | 'stale' | 'session' | 'size' | 'missing'
  | 'burst' | 'personal' | 'global' | 'provider' | 'unavailable' | 'failed' | 'invalid'

const issues = {
  en: {
    offline: 'You’re offline. Reconnect before extracting or adding suggestions.',
    sync: 'This chapter could not be synced. Save it to your account, then try again — your suggestions are unchanged.',
    stale: 'The saved chapter has changed since these suggestions were made. Your edits here are preserved; extract again from the current chapter.',
    session: 'Your session has ended. Sign in again, then reopen this chapter — your suggestions here are preserved.',
    size: 'This chapter is too large to save. Shorten it or continue in a new chapter.',
    missing: 'This chapter is no longer available. Reopen the story and try again.',
    burst: 'Too many requests in a short time. Wait a minute, then try again.',
    personal: 'You’ve reached your daily limit. It resets at midnight UTC.',
    global: 'Inku has reached its shared daily limit. It resets at midnight UTC.',
    provider: 'Cloudflare Workers AI has reached its usage limit. Try again later.',
    unavailable: 'Entity suggestions are currently unavailable. You can still write, save, and export.',
    failed: 'That didn’t work. Try again; your manuscript and suggestions are unchanged.',
    invalid: 'Check the name and field limits before adding this suggestion.',
  },
  id: {
    offline: 'Kamu sedang luring. Sambungkan kembali sebelum mengekstrak atau menambahkan saran.',
    sync: 'Bab ini belum bisa disinkronkan. Simpan ke akun, lalu coba lagi — saranmu tidak berubah.',
    stale: 'Bab tersimpan telah berubah sejak saran ini dibuat. Suntinganmu di sini tetap ada; ekstrak lagi dari bab saat ini.',
    session: 'Sesimu berakhir. Masuk lagi, lalu buka kembali bab ini — saranmu di sini tetap ada.',
    size: 'Bab ini terlalu besar untuk disimpan. Persingkat atau lanjutkan di bab baru.',
    missing: 'Bab ini sudah tidak tersedia. Buka kembali cerita dan coba lagi.',
    burst: 'Terlalu banyak permintaan dalam waktu singkat. Tunggu satu menit, lalu coba lagi.',
    personal: 'Batas harianmu tercapai. Batas diatur ulang pada tengah malam UTC.',
    global: 'Batas harian bersama Inku tercapai. Batas diatur ulang pada tengah malam UTC.',
    provider: 'Batas penggunaan Cloudflare Workers AI tercapai. Coba lagi nanti.',
    unavailable: 'Saran entitas sedang tidak tersedia. Kamu tetap bisa menulis, menyimpan, dan mengekspor.',
    failed: 'Tidak berhasil. Coba lagi; naskah dan saranmu tidak berubah.',
    invalid: 'Periksa nama dan batas isian sebelum menambahkan saran ini.',
  },
} satisfies Record<'en' | 'id', Record<EntityReviewIssue, string>>

export const entityReviewCopy = {
  en: {
    trigger: 'Review entities',
    title: 'Review suggested entities',
    disclosure: 'Optional AI extraction. When you select Extract, Inku first saves this chapter, then sends the saved chapter text to Cloudflare Workers AI to suggest characters, items, and locations. This uses Inku’s shared daily AI quota.',
    privacyNewTab: 'Privacy (opens in a new tab)',
    notes: [
      'Only the saved chapter is used — never unsaved typing that could not be synced.',
      'Nothing is added to your story deck and your manuscript is not changed until you approve a suggestion.',
      'Each suggestion shows the exact saved passage it came from. Edit it, approve it, or skip it.',
    ],
    extract: 'Extract from saved chapter',
    extracting: 'Saving the chapter and looking for entities…',
    cancel: 'Cancel',
    close: 'Close',
    partial: 'Only part of this chapter was considered. Suggestions may be incomplete.',
    evidence: 'Saved passage',
    approve: 'Add to deck',
    approving: 'Adding…',
    reject: 'Skip',
    skipped: 'Skipped — not added to the deck.',
    added: 'Added to your story deck.',
    duplicate: (name: string) =>
      `“${name}” is already in your deck. It was not overwritten — rename or edit this suggestion, then try again, or skip it.`,
    summary: (review: number, added: number, skipped: number) =>
      `${review} to review · ${added} added · ${skipped} skipped`,
    empty: 'No entities were found in the saved chapter.',
    discardRemaining: 'Close without adding the remaining suggestions? Approved entries stay in your deck.',
    savedNotice: (count: number) => count === 1
      ? '1 entry added to your story deck.'
      : `${count} entries added to your story deck.`,
    issues: issues.en,
  },
  id: {
    trigger: 'Tinjau entitas',
    title: 'Tinjau entitas yang disarankan',
    disclosure: 'Ekstraksi AI bersifat opsional. Saat kamu memilih Ekstrak, Inku pertama-tama menyimpan bab ini, lalu mengirim teks bab tersimpan ke Cloudflare Workers AI untuk menyarankan tokoh, benda, dan lokasi. Ini menggunakan kuota AI harian bersama Inku.',
    privacyNewTab: 'Privasi (dibuka di tab baru)',
    notes: [
      'Hanya bab tersimpan yang digunakan — tidak pernah ketikan yang belum tersinkron.',
      'Tidak ada yang ditambahkan ke katalog ceritamu dan naskahmu tidak berubah sampai kamu menyetujui sebuah saran.',
      'Setiap saran menunjukkan kutipan tersimpan yang menjadi dasarnya. Sunting, setujui, atau lewati saran itu.',
    ],
    extract: 'Ekstrak dari bab tersimpan',
    extracting: 'Menyimpan bab dan mencari entitas…',
    cancel: 'Batal',
    close: 'Tutup',
    partial: 'Hanya sebagian bab ini yang dipertimbangkan. Saran mungkin belum lengkap.',
    evidence: 'Kutipan tersimpan',
    approve: 'Tambahkan ke katalog',
    approving: 'Menambahkan…',
    reject: 'Lewati',
    skipped: 'Dilewati — tidak ditambahkan ke katalog.',
    added: 'Ditambahkan ke katalog ceritamu.',
    duplicate: (name: string) =>
      `“${name}” sudah ada di katalogmu. Entri itu tidak ditimpa — ubah nama atau sunting saran ini, lalu coba lagi, atau lewati.`,
    summary: (review: number, added: number, skipped: number) =>
      `${review} untuk ditinjau · ${added} ditambahkan · ${skipped} dilewati`,
    empty: 'Tidak ada entitas yang ditemukan di bab tersimpan.',
    discardRemaining: 'Tutup tanpa menambahkan saran yang tersisa? Entri yang sudah disetujui tetap ada di katalogmu.',
    savedNotice: (count: number) => `${count} entri ditambahkan ke katalog ceritamu.`,
    issues: issues.id,
  },
}

const quiet = `${quietClass} px-3 text-sm`
const candidateKeys = ['kind', 'name', 'summary', 'quote'] as const
const entryKeys = ['id', 'storyId', 'kind', 'name', 'summary', 'details', 'version', 'createdAt', 'updatedAt'] as const
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function ownFields(value: unknown, keys: readonly string[]): Map<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return
  try {
    if (Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
      || Reflect.ownKeys(value).length !== keys.length) return
    const fields = new Map<string, unknown>()
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return
      fields.set(key, descriptor.value)
    }
    return fields
  } catch {
    return undefined
  }
}

function boundedText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && Array.from(value.trim()).length <= limit
}

/**
 * Accept only the exact M20 extraction result (version/partialContext/
 * candidates) and normalize it for review; any other spelling is rejected.
 */
export function parseExtraction(value: unknown, expectedVersion: number): ReviewedExtraction {
  const failed = () => new ContinuationError('failed')
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw failed()
  const fields = ownFields(value, ['version', 'partialContext', 'candidates'])
  if (!fields) throw failed()
  const version = fields.get('version')
  const partial = fields.get('partialContext')
  const rawCandidates = fields.get('candidates')
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1
    || typeof partial !== 'boolean' || !Array.isArray(rawCandidates)
    || rawCandidates.length > EXTRACTION_CANDIDATE_LIMIT) {
    throw failed()
  }
  if (version !== expectedVersion) throw new ContinuationError('stale')

  const candidates: EntityCandidate[] = []
  for (const raw of rawCandidates) {
    const candidate = ownFields(raw, candidateKeys)
    if (!candidate) throw failed()
    const kind = candidate.get('kind')
    const name = candidate.get('name')
    const summary = candidate.get('summary')
    const quote = candidate.get('quote')
    if (!isDeckKind(kind) || !boundedText(name, DECK_NAME_LIMIT) || !name.trim()
      || !boundedText(summary, DECK_SUMMARY_LIMIT)
      || typeof quote !== 'string' || !quote.trim() || quote.length > 4000
      // In Unicode mode this matches only unpaired surrogates.
      || /[\uD800-\uDFFF]/u.test(quote)) throw failed()
    candidates.push({ kind, name: name.trim(), summary: summary.trim(), quote })
  }
  return { version, partial, candidates }
}

export function candidateToDraft(candidate: EntityCandidate): DeckDraft {
  return { kind: candidate.kind, name: candidate.name, summary: candidate.summary, details: {} }
}

function parseEntry(value: unknown, storyId: string): DeckEntry | undefined {
  const fields = ownFields(value, entryKeys)
  if (!fields) return
  const id = fields.get('id')
  const owner = fields.get('storyId')
  const version = fields.get('version')
  const createdAt = fields.get('createdAt')
  const updatedAt = fields.get('updatedAt')
  const draft = parseDeckDraft({
    kind: fields.get('kind'), name: fields.get('name'),
    summary: fields.get('summary'), details: fields.get('details'),
  })
  if (typeof id !== 'string' || id.length !== 36 || !uuid.test(id) || owner !== storyId || !draft
    || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1
    || typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0
    || typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0) return
  return { ...draft, id, storyId, version, createdAt, updatedAt }
}

export function parseApproveResponse(value: unknown, storyId: string): ApproveResponse | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return
  if (Reflect.ownKeys(value).length !== 1) return
  const fields = ownFields(value, ['entry']) ?? ownFields(value, ['duplicate'])
  if (!fields) return
  const [key, raw] = [...fields.entries()][0]
  const entry = parseEntry(raw, storyId)
  if (!entry) return
  return key === 'entry' ? { entry } : { duplicate: entry }
}

export function entityReviewIssue(error: unknown): EntityReviewIssue {
  if (error instanceof ContinuationError) {
    return error.issue === 'caret' || error.issue === 'failed' ? 'failed' : error.issue
  }
  if (error instanceof StoryApiError) {
    if (error.status === 401) return 'session'
    if (error.status === 404) return 'missing'
    if (error.status === 409) return 'stale'
    if (error.status === 503) return 'unavailable'
    if (error.status === 400) return 'invalid'
    if (error.status === 429) {
      switch (error.code) {
        case 'AI_RATE_LIMIT': return 'burst'
        case 'AI_ACCOUNT_DAILY': return 'personal'
        case 'AI_GLOBAL_DAILY': return 'global'
        case 'AI_PROVIDER_EXHAUSTED': return 'provider'
      }
    }
  }
  return 'failed'
}

type Reviewed = {
  key: string
  quote: string
  draft: DeckDraft
  status: 'pending' | 'approved' | 'rejected' | 'duplicate'
  duplicateName?: string
  issue?: EntityReviewIssue
}
type Captured = { editSeq: number; version: number }

export function EntityReview({ config, request, locked }: {
  config: ContinuationConfig
  request: Request
  locked: boolean
}) {
  const { sync, userId, sessionId, storyId, volumeId, language } = config
  const text = entityReviewCopy[language]
  const labels = deckKinds[language]
  const trigger = useRef<HTMLButtonElement>(null)
  const reviewSummary = useRef<HTMLParagraphElement>(null)
  const scope = useRef<AbortController | null>(null)
  const pending = useRef<string | undefined>(undefined)
  const returnFocus = useRef(false)
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<'consent' | 'review'>('consent')
  const [candidates, setCandidates] = useState<Reviewed[]>([])
  const [partial, setPartial] = useState(false)
  const [captured, setCaptured] = useState<Captured>()
  const [globalIssue, setGlobalIssue] = useState<EntityReviewIssue>()
  const [work, setWork] = useState<string>()
  const [offline, setOffline] = useState(sync.state.offline)
  const [notice, setNotice] = useState<string>()

  useLayoutEffect(() => {
    setOpen(false)
    setPhase('consent')
    setCandidates([])
    setPartial(false)
    setCaptured(undefined)
    setGlobalIssue(undefined)
    setWork(undefined)
    setNotice(undefined)
    return () => {
      scope.current?.abort()
      scope.current = null
      pending.current = undefined
    }
  }, [sync, userId, sessionId, storyId, volumeId, language])

  useLayoutEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false
      trigger.current?.focus()
    }
  }, [open])

  useLayoutEffect(() => {
    if (open && phase === 'review') reviewSummary.current?.focus()
  }, [open, phase])

  // Editing in another tab, a lost session, or a lock change must surface
  // immediately; the in-progress suggestions stay exactly as the writer left them.
  useLayoutEffect(() => sync.watchContinuation(() => {
    setOffline(sync.state.offline)
    if (sync.state.issue === 'session') {
      setGlobalIssue('session')
      return
    }
    if (!captured || phase !== 'review') return
    const snapshot = sync.continuationSnapshot
    if (snapshot.editSeq !== captured.editSeq || snapshot.version !== captured.version) {
      setGlobalIssue((current) => current ?? 'stale')
    }
  }), [sync, captured, phase])

  const { isCurrent } = config
  const busy = !!work
  const blocked = locked || globalIssue === 'session' || globalIssue === 'stale'
  const pendingCount = candidates.filter((c) => c.status === 'pending' || c.status === 'duplicate').length
  const addedCount = candidates.filter((c) => c.status === 'approved').length
  const skippedCount = candidates.filter((c) => c.status === 'rejected').length

  function finish() {
    scope.current?.abort()
    scope.current = null
    pending.current = undefined
    returnFocus.current = true
    setNotice(addedCount > 0 ? text.savedNotice(addedCount) : undefined)
    setOpen(false)
    setWork(undefined)
  }

  function requestClose() {
    if (pending.current) return
    if (phase === 'review' && pendingCount > 0 && !window.confirm(text.discardRemaining)) return
    finish()
  }

  function openDialog() {
    if (scope.current || locked || !isCurrent()) return
    scope.current = new AbortController()
    setPhase('consent')
    setCandidates([])
    setPartial(false)
    setCaptured(undefined)
    setGlobalIssue(undefined)
    setWork(undefined)
    setNotice(undefined)
    setOpen(true)
  }

  function currentScope(controller: AbortController) {
    return scope.current === controller && !controller.signal.aborted
  }

  async function extract() {
    const controller = scope.current
    if (!controller || pending.current || locked || globalIssue === 'session') return
    pending.current = 'extract'
    setWork('extract')
    setGlobalIssue(undefined)
    // Fresh guard at the explicit click, following the M19 prepareMention
    // pattern: capture the edit sequence, flush to an acknowledged save,
    // and only then read the server version the extraction is bound to.
    const editSeq = sync.continuationSnapshot.editSeq
    const guard = () => {
      controller.signal.throwIfAborted()
      if (locked || !isCurrent()) throw new ContinuationError('stale')
    }
    try {
      guard()
      requireEdition(sync, editSeq)
      const saved = await sync.flush().catch(() => false)
      guard()
      requireEdition(sync, editSeq)
      if (!saved) throw new ContinuationError('sync')
      const version = sync.continuationSnapshot.version
      requireEdition(sync, editSeq, version)
      const raw = await request<ExtractionResult>('/api/ai/extract', {
        method: 'POST', signal: controller.signal,
        body: { storyId, volumeId, chapterId: sync.chapterId, chapterVersion: version, language },
      })
      guard()
      requireEdition(sync, editSeq, version)
      const result = parseExtraction(raw, version)
      if (!currentScope(controller)) return
      setCaptured({ editSeq, version })
      setPartial(result.partial)
      setCandidates(result.candidates.map((candidate) => ({
        key: crypto.randomUUID(),
        quote: candidate.quote,
        draft: candidateToDraft(candidate),
        status: 'pending' as const,
      })))
      setPhase('review')
    } catch (error) {
      if (currentScope(controller)) setGlobalIssue(entityReviewIssue(error))
    } finally {
      if (scope.current === controller) {
        pending.current = undefined
        if (currentScope(controller)) setWork(undefined)
      }
    }
  }

  async function approve(candidate: Reviewed) {
    const controller = scope.current
    if (!controller || pending.current || locked || blocked || !captured) return
    const draft = parseDeckDraft(candidate.draft)
    if (!draft) {
      setCandidates((current) => current.map((c) =>
        c.key === candidate.key ? { ...c, issue: 'invalid' as const } : c))
      return
    }
    const guard = () => {
      controller.signal.throwIfAborted()
      if (locked || !isCurrent()) throw new ContinuationError('stale')
    }
    pending.current = candidate.key
    setWork(candidate.key)
    try {
      guard()
      // The approval stays bound to the extraction snapshot: the chapter must
      // still be acknowledged at exactly that edit and version.
      requireEdition(sync, captured.editSeq, captured.version)
      const raw = await request<unknown>(`${storiesApi(storyId)}/deck/approve`, {
        method: 'POST', signal: controller.signal,
        body: { chapterId: sync.chapterId, chapterVersion: captured.version, draft },
      })
      guard()
      requireEdition(sync, captured.editSeq, captured.version)
      const result = parseApproveResponse(raw, storyId)
      if (!result) throw new ContinuationError('failed')
      if (!currentScope(controller)) return
      if ('entry' in result) {
        const { kind, name, summary, details } = result.entry
        setCandidates((current) => current.map((c) => c.key === candidate.key ? {
          ...c, status: 'approved' as const, draft: { kind, name, summary, details }, issue: undefined,
        } : c))
      } else {
        // No overwrite happened. Preserve the writer's draft so it can be
        // renamed or edited, then approved again under a different name.
        setCandidates((current) => current.map((c) => c.key === candidate.key ? {
          ...c, status: 'duplicate' as const, duplicateName: result.duplicate.name, issue: undefined,
        } : c))
      }
    } catch (error) {
      if (!currentScope(controller)) return
      const issue = entityReviewIssue(error)
      if (issue === 'stale' || issue === 'session') setGlobalIssue(issue)
      setCandidates((current) => current.map((c) =>
        c.key === candidate.key ? { ...c, issue } : c))
    } finally {
      if (scope.current === controller) {
        pending.current = undefined
        if (currentScope(controller)) setWork(undefined)
      }
    }
  }

  function reject(candidate: Reviewed) {
    if (pending.current) return
    setCandidates((current) => current.map((c) =>
      c.key === candidate.key ? { ...c, status: 'rejected' as const, issue: undefined } : c))
  }

  function editCandidate(candidate: Reviewed, draft: DeckDraft) {
    setCandidates((current) => current.map((c) => c.key !== candidate.key ? c : {
      ...c,
      draft,
      issue: undefined,
      ...(c.status === 'duplicate' ? { status: 'pending' as const, duplicateName: undefined } : {}),
    }))
  }

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" className={`${quietClass} px-2 font-sans text-sm`}
      disabled={locked} onClick={openDialog}>{text.trigger}</button>
    <span role="status" className={notice ? `order-last basis-full ${detailClass}` : 'sr-only'}>
      {notice}
    </span>
    {open && <EditorDialog title={text.title} locked={busy} onClose={requestClose}>
      {phase === 'consent' ? (
        <div className="mt-3 grid gap-4">
          <p className={detailClass}>{text.disclosure}</p>
          <ul className="list-disc ps-5 text-sm text-secondary-ink">
            {text.notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
          <a href="/privacy" target="_blank" rel="noopener noreferrer"
            className={`${quiet} -ms-3 w-fit underline underline-offset-4`}>{text.privacyNewTab}</a>
          {work === 'extract' && <p role="status" className={detailClass}>{text.extracting}</p>}
          {globalIssue && <p role="alert" className={detailClass}>{text.issues[globalIssue]}</p>}
          {offline && !globalIssue && <p role="status" className={detailClass}>{text.issues.offline}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={quiet} disabled={busy} onClick={requestClose}>{text.cancel}</button>
            <button type="button" className={buttonClass} data-initial-focus
              disabled={busy || locked || offline || globalIssue === 'session'}
              onClick={() => void extract()}>{text.extract}</button>
          </div>
        </div>
      ) : (
        <div className="mt-3 grid gap-4">
          <p ref={reviewSummary} tabIndex={-1} className="text-sm text-secondary-ink">
            {text.summary(pendingCount, addedCount, skippedCount)}
          </p>
          {work === 'extract' && <p role="status" className={detailClass}>{text.extracting}</p>}
          {partial && <p className={detailClass}>{text.partial}</p>}
          {globalIssue && <p role="alert" className={detailClass}>{text.issues[globalIssue]}</p>}
          {candidates.length === 0 && !globalIssue && <p className={detailClass}>{text.empty}</p>}
          {candidates.map((candidate) => {
            const decided = candidate.status === 'approved' || candidate.status === 'rejected'
            const candidateWork = work === candidate.key
            return (
              <section key={candidate.key} aria-label={candidate.draft.name || undefined}
                className="grid min-w-0 gap-3 rounded-md border border-hairline p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-serif text-base font-semibold">
                    {labels[candidate.draft.kind].singular}
                  </h3>
                  {candidate.status === 'approved' && <span className={detailClass}>{text.added}</span>}
                  {candidate.status === 'rejected' && <span className={detailClass}>{text.skipped}</span>}
                </div>
                <div className="min-w-0">
                  <p className={`${detailClass} mb-1 font-semibold`}>{text.evidence}</p>
                  <blockquote dir="auto"
                    className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-sm bg-raised px-3 py-2 font-serif text-sm">
                    {candidate.quote}
                  </blockquote>
                </div>
                <DeckProfile language={language} value={candidate.draft}
                  onChange={(draft) => editCandidate(candidate, draft)}
                  disabled={busy || locked || decided} />
                {candidate.status === 'duplicate' && candidate.duplicateName &&
                  <p role="alert" className={detailClass}>{text.duplicate(candidate.duplicateName)}</p>}
                {candidate.issue && <p role="alert" className={detailClass}>{text.issues[candidate.issue]}</p>}
                {!decided && (
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" className={quiet} disabled={busy || locked}
                      aria-label={`${text.reject}: ${candidate.draft.name}`}
                      onClick={() => reject(candidate)}>{text.reject}</button>
                    <button type="button" className={`${buttonClass} px-3`}
                      disabled={busy || locked || blocked || !candidate.draft.name.trim()}
                      aria-label={`${text.approve}: ${candidate.draft.name}`}
                      onClick={() => void approve(candidate)}>
                      {candidateWork ? text.approving : text.approve}
                    </button>
                  </div>
                )}
              </section>
            )
          })}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={quiet} disabled={busy} onClick={requestClose}>{text.close}</button>
          </div>
        </div>
      )}
    </EditorDialog>}
  </>
}

import type { ChapterDetail, ContinueRequest, ContinueResult } from '../../shared/contracts'
import { CHAPTER_MAX_BYTES, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument } from '../../shared/document'
import { StoryApiError } from '../library/api'
import { citationPreview } from './continuationText'
import type { ChapterSync } from './sync'

export type ContinueIssue = 'caret' | 'offline' | 'sync' | 'stale' | 'session' | 'size' |
  'burst' | 'personal' | 'global' | 'provider' | 'unavailable' | 'failed'

export class ContinuationError extends Error {
  constructor(readonly issue: ContinueIssue) { super(issue) }
}

export function continuationIssue(error: unknown): ContinueIssue {
  if (error instanceof ContinuationError) return error.issue
  if (error instanceof StoryApiError) {
    if (error.status === 401) return 'session'
    if (error.status === 409 || error.status === 404) return 'stale'
    if (error.status === 503) return 'unavailable'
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

type Sync = Pick<ChapterSync, 'continuationSnapshot' | 'state' | 'flush'>
type Guard = () => void
type ChapterReader = (id: string, signal: AbortSignal) => Promise<unknown>
type Citation = NonNullable<ContinueResult['citation']>

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function index(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function boundedText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !!value.trim() && measureBytes(value) <= limit
}

export function readContinueResult(value: unknown, request: ContinueRequest): ContinueResult {
  const bad = () => new ContinuationError('failed')
  if (!object(value)) throw bad()
  const { version, partialContext, prose, observation, citation } = value
  if (!index(version, 1) || typeof partialContext !== 'boolean') throw bad()
  if (version !== request.chapterVersion) throw new ContinuationError('stale')
  if (prose === null) {
    if (observation !== null || citation !== null) throw bad()
    return { version, partialContext, prose, observation, citation }
  }
  if (!boundedText(prose, 8_000)) throw bad()
  if (observation === null && citation === null) return { version, partialContext, prose, observation, citation }
  if (!boundedText(observation, 1_200) || !object(citation)) throw bad()
  const { chapterId, chapterVersion, block, start, end, quote } = citation
  // The chapter ID is encoded when reading the source. The fresh chapter must
  // also match it exactly and be in this story.
  if (!boundedText(chapterId, 128) || !/^[a-z0-9_-]+$/i.test(chapterId) || !index(chapterVersion, 1) || !index(block) || !index(start) ||
    !index(end, start + 1) || !boundedText(quote, 1_600) || quote.length > 400 || end - start !== quote.length) throw bad()
  if (chapterId === request.chapterId && (chapterVersion !== version ||
    block > request.cursor.block || (block === request.cursor.block && end > request.cursor.offset))) {
    throw new ContinuationError('stale')
  }
  return { version, partialContext, prose, observation, citation: { chapterId, chapterVersion, block, start, end, quote } }
}

export function continuationBlock(sync: Sync): ContinueIssue | undefined {
  const { offline, issue } = sync.state
  if (issue === 'session') return 'session'
  if (!sync.continuationSnapshot.available) return 'stale'
  if (offline) return 'offline'
  if (issue === 'sizeError') return 'size'
  if (issue && issue !== 'saveError') return 'sync'
}

export function requireEdition(sync: Sync, editSeq: number, version?: number) {
  const snapshot = sync.continuationSnapshot
  if (snapshot.editSeq !== editSeq || (version !== undefined && snapshot.version !== version)) {
    throw new ContinuationError('stale')
  }
  const blocked = continuationBlock(sync)
  if (blocked) throw new ContinuationError(blocked)
  if (version !== undefined && (snapshot.acknowledgedEditSeq !== editSeq || sync.state.dirty ||
      sync.state.saving || sync.state.issue)) throw new ContinuationError('sync')
}

export async function requestContinuation(options: {
  sync: Sync
  editSeq: number
  anchor: Omit<ContinueRequest, 'chapterVersion'>
  signal: AbortSignal
  current: Guard
  measure: () => number
  post: (body: ContinueRequest, signal: AbortSignal) => Promise<unknown>
}) {
  const { sync, editSeq, signal, current, measure, post } = options
  const guard = () => { signal.throwIfAborted(); current() }
  guard()
  requireEdition(sync, editSeq)
  if (measure() > CHAPTER_MAX_BYTES) throw new ContinuationError('size')
  const saved = await sync.flush()
  guard()
  requireEdition(sync, editSeq)
  if (!saved) throw new ContinuationError('sync')
  const version = sync.continuationSnapshot.version
  requireEdition(sync, editSeq, version)
  const { storyId, volumeId, chapterId, cursor: { block, offset }, language } = options.anchor
  const body: ContinueRequest = { storyId, volumeId, chapterId, cursor: { block, offset }, language, chapterVersion: version }
  const raw = await post(body, signal)
  guard()
  requireEdition(sync, editSeq, version)
  return { body, result: readContinueResult(raw, body) }
}

async function readSavedChapter(read: ChapterReader, request: ContinueRequest, signal: AbortSignal, citation?: Citation) {
  const id = citation?.chapterId ?? request.chapterId
  const version = citation?.chapterVersion ?? request.chapterVersion
  signal.throwIfAborted()
  const chapter = await read(id, signal)
  signal.throwIfAborted()
  if (!object(chapter) || chapter.id !== id || chapter.storyId !== request.storyId || chapter.version !== version ||
    (id === request.chapterId && chapter.volumeId !== request.volumeId) ||
    !boundedText(chapter.volumeId, 128) || typeof chapter.title !== 'string' ||
    chapter.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !validateDocument(chapter.content)) {
    throw new ContinuationError('stale')
  }
  return { content: chapter.content, title: chapter.title, volumeId: chapter.volumeId }
}

function verifiedPassage(chapter: Pick<ChapterDetail, 'content' | 'title' | 'volumeId'>, citation: Citation) {
  const passage = citationPreview(chapter.content, citation)
  if (!passage) throw new ContinuationError('stale')
  return { ...passage, chapterTitle: chapter.title, volumeId: chapter.volumeId }
}

export async function readPassage(read: ChapterReader, request: ContinueRequest, citation: Citation, signal: AbortSignal) {
  return verifiedPassage(await readSavedChapter(read, request, signal, citation), citation)
}

export async function verifyBeforeInsertion(read: ChapterReader, request: ContinueRequest, result: ContinueResult, signal: AbortSignal) {
  const { citation } = result
  // When the citation is elsewhere, read it first and check the active
  // snapshot last, as close as possible to the synchronous local insert.
  if (citation && citation.chapterId !== request.chapterId) await readPassage(read, request, citation, signal)
  const active = await readSavedChapter(read, request, signal)
  if (citation?.chapterId === request.chapterId) verifiedPassage(active, citation)
}
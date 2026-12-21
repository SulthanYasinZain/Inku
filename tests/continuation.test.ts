import { describe, expect, it, vi } from 'vitest'
import type { ChapterDetail, ContinueRequest, ContinueResult } from '../shared/contracts'
import { CHAPTER_MAX_BYTES, DOCUMENT_SCHEMA_VERSION } from '../shared/document'
import {
  continuationIssue, readContinueResult, readPassage, requestContinuation, verifyBeforeInsertion,
} from '../src/editor/continuation'
import { ChapterSync } from '../src/editor/sync'
import { StoryApiError } from '../src/library/api'

const key = { userId: 'writer', storyId: 'story', chapterId: 'chapter' }
const chapter: ChapterDetail = {
  id: key.chapterId, storyId: key.storyId, volumeId: 'volume', title: 'Chapter', position: 1,
  schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 1, updatedAt: 1,
  content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'The tide' }] }] },
}
const anchor = {
  storyId: key.storyId, volumeId: chapter.volumeId, chapterId: key.chapterId,
  cursor: { block: 0, offset: 8 }, language: 'id' as const,
}
const body: ContinueRequest = { ...anchor, chapterVersion: 1 }
const citation = { chapterId: chapter.id, chapterVersion: 1, block: 0, start: 4, end: 8, quote: 'tide' }
const result: ContinueResult = { version: 1, partialContext: true, prose: 'rose.', observation: 'Earlier tide', citation }

function setup() {
  const put = vi.fn(async () => ({ id: chapter.id, updatedAt: 2, version: 2 }))
  const sync = new ChapterSync(key, chapter, {
    writeDraft: async () => {}, removeDraft: async () => {}, put, get: async () => chapter,
    onChange: vi.fn(), onSaved: vi.fn(), onMeasure: vi.fn(),
  }, { online: true })
  const controller = new AbortController()
  const post = vi.fn(async (request: ContinueRequest) => ({ ...result, version: request.chapterVersion, citation: null, observation: null }))
  const start = (bytes = 100) => requestContinuation({
    sync, editSeq: sync.continuationSnapshot.editSeq, signal: controller.signal,
    anchor: { ...anchor, ...key }, current: vi.fn(), post, measure: () => bytes,
  })
  return { sync, controller, post, put, start }
}

describe('continuation snapshot', () => {
  it('flushes title edits, sends only acknowledged metadata and retries a failed PUT first', async () => {
    const { sync, put, post, start } = setup()
    sync.edit({ title: 'New title' })
    put.mockRejectedValueOnce(new Error())
    await expect(start()).rejects.toMatchObject({ issue: 'sync' })
    expect(post).not.toHaveBeenCalled()
    await start()
    expect(put).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...body, chapterVersion: 2 }, expect.anything())
    await sync.dispose()
  })

  it('does not send after another edit during the flush, even if the chapter becomes clean', async () => {
    const { sync, start, put, post } = setup()
    sync.edit({ title: 'Changed' })
    put.mockImplementationOnce(async () => {
      sync.edit({ title: chapter.title })
      return { id: chapter.id, version: 2, updatedAt: 2 }
    }).mockResolvedValueOnce({ id: chapter.id, version: 3, updatedAt: 3 })
    await expect(start()).rejects.toMatchObject({ issue: 'stale' })
    expect(sync.state.dirty).toBe(false)
    expect(post).not.toHaveBeenCalled()
    await sync.dispose()
  })

  it.each(['offline', 'session', 'hold', 'size', 'conflict'])('blocks %s before sending', async (reason) => {
    const { sync, start, put, post } = setup()
    if (reason === 'offline') sync.setOnline(false)
    if (reason === 'session') sync.setAuthorized(false)
    if (reason === 'hold') sync.hold(true)
    if (reason === 'conflict') {
      sync.edit({ title: 'Changed' })
      put.mockRejectedValueOnce(new StoryApiError(409))
    }
    await expect(start(reason === 'size' ? CHAPTER_MAX_BYTES + 1 : 1)).rejects.toMatchObject({
      issue: reason === 'hold' ? 'stale' : reason === 'conflict' ? 'sync' : reason,
    })
    expect(post).not.toHaveBeenCalled()
    await sync.dispose()
  })

  it.each(['title', 'undo', 'abort'])('rejects late responses after %s', async (reason) => {
    const { sync, start, post, controller } = setup()
    const listener = vi.fn()
    const stop = sync.watchContinuation(listener)
    post.mockImplementationOnce(async () => {
      if (reason === 'abort') controller.abort()
      else if (reason === 'title') sync.edit({ title: 'New title' })
      else {
        sync.edit({ read: () => ({ type: 'doc', content: [] }) })
        sync.edit({ read: () => chapter.content })
        expect(listener).toHaveBeenCalledTimes(2)
      }
      return { ...result, observation: null, citation: null }
    })
    await expect(start()).rejects.toMatchObject(reason === 'abort' ? { name: 'AbortError' } : { issue: 'stale' })
    stop()
    await sync.dispose()
  })
})

describe('continuation review', () => {
  const signal = new AbortController().signal
  it('distinguishes no context and no match from malformed or stale responses', () => {
    const unmatched = { ...result, observation: null, citation: null }
    expect(readContinueResult(unmatched, body).prose).toBe('rose.')
    expect(readContinueResult({ ...unmatched, prose: null }, body).prose).toBeNull()
    expect(readContinueResult(result, body)).toEqual(result)
    for (const patch of [
      { version: 2 }, { observation: null }, { citation: null }, { prose: null }, { partialContext: 1 },
      { prose: '海'.repeat(3000) }, { citation: { ...citation, chapterId: '..' } },
      { citation: { ...citation, chapterVersion: 2 } }, { citation: { ...citation, start: 5, end: 9 } },
    ]) expect(() => readContinueResult({ ...result, ...patch }, body)).toThrow()
  })

  it('checks the exact source again before inserting and reads the active chapter last', async () => {
    const other = { ...chapter, id: 'earlier', volumeId: 'other' }
    const source = { ...citation, chapterId: other.id }
    const read = vi.fn(async (id: string) => id === other.id ? other : chapter)
    await expect(readPassage(read, body, source, signal)).resolves.toMatchObject({ quote: 'tide', volumeId: 'other' })
    await verifyBeforeInsertion(read, body, { ...result, citation: source }, signal)
    expect(read.mock.calls.map(([id]) => id)).toEqual(['earlier', 'earlier', 'chapter'])
    other.version++
    await expect(verifyBeforeInsertion(read, body, { ...result, citation: source }, signal)).rejects.toThrow('stale')
  })

  it('refuses changed versions, ownership, volume and invented same-chapter spans', async () => {
    for (const patch of [{ version: 2 }, { storyId: 'other' }, { volumeId: 'other' }, { id: 'other' }]) {
      await expect(verifyBeforeInsertion(async () => ({ ...chapter, ...patch }), body, result, signal)).rejects.toThrow('stale')
    }
    await expect(verifyBeforeInsertion(async () => chapter, body, {
      ...result, citation: { ...citation, quote: 'time' },
    }, signal)).rejects.toThrow('stale')
  })

  it.each([
    [429, 'AI_RATE_LIMIT', 'burst'], [429, 'AI_ACCOUNT_DAILY', 'personal'], [429, 'AI_GLOBAL_DAILY', 'global'],
    [429, 'AI_PROVIDER_EXHAUSTED', 'provider'], [401, '', 'session'], [409, '', 'stale'],
    [503, '', 'unavailable'], [502, '', 'failed'],
  ] as const)('maps %s %s without provider details', (status, code, issue) => {
    expect(continuationIssue(new StoryApiError(status, code))).toBe(issue)
  })
})

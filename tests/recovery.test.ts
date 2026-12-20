import { createStore, get, getMany, update } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAPTER_MAX_BYTES, DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION, measureBytes } from '../shared/document'
import { listDrafts, readDraft, removeDraft, writeDraft, type DraftKey, type RecoveryDraft } from '../src/editor/recovery'

const storage = vi.hoisted(() => {
  const rows = new Map<string, unknown>()
  let tail = Promise.resolve()
  function enqueue<T>(work: () => T | Promise<T>): Promise<T> {
    const result = tail.then(work)
    tail = result.then(() => {}, () => {})
    return result
  }
  return { rows, enqueue, abort: undefined as Error | undefined }
})

vi.mock('idb-keyval', () => ({
  createStore: vi.fn(() => (mode: string, use: (objectStore: unknown) => Promise<void>) => {
    if (mode !== 'readwrite') throw new Error('Expected a readwrite transaction')
    return storage.enqueue(() => {
      const transaction: { oncomplete?: () => void; onabort?: () => void; error?: Error } = {}
      let readKey: string
      let deleteKey: string | undefined
      const request: { result?: unknown; onsuccess?: () => void } = {}
      const done = use({
        transaction,
        get: (key: string) => { readKey = key; return request },
        delete: (key: string) => { deleteKey = key },
      })
      request.result = storage.rows.get(readKey!)
      request.onsuccess?.()
      if (storage.abort) {
        transaction.error = storage.abort
        transaction.onabort?.()
      } else {
        if (deleteKey !== undefined) storage.rows.delete(deleteKey)
        transaction.oncomplete?.()
      }
      return done
    })
  }),
  get: vi.fn((key: string) => storage.enqueue(() => storage.rows.get(key))),
  getMany: vi.fn((keys: string[]) => storage.enqueue(() => keys.map((key) => storage.rows.get(key)))),
  keys: vi.fn(() => storage.enqueue(() => [...storage.rows.keys()])),
  update: vi.fn((key: string, apply: (value: unknown) => unknown) => storage.enqueue(() => {
    storage.rows.set(key, structuredClone(apply(storage.rows.get(key))))
  })),
}))

const key = { userId: 'account', storyId: 'story', chapterId: 'chapter' }
const slot = ({ userId, storyId, chapterId }: DraftKey = key) => JSON.stringify([userId, storyId, chapterId])
const draft = (overrides: Partial<RecoveryDraft> = {}): RecoveryDraft => ({
  ...key, title: 'A chapter', content: DEFAULT_DOC, schemaVersion: DOCUMENT_SCHEMA_VERSION,
  baseVersion: 1, editSeq: 1, updatedAt: 100, writerId: 'writer', ...overrides,
})

beforeEach(() => {
  storage.rows.clear()
  storage.abort = undefined
  vi.clearAllMocks()
})

describe('chapter recovery drafts', () => {
  it('does not open storage on import or for guest and invalid scopes', async () => {
    const guest = draft({ userId: '' })
    expect(await readDraft(guest)).toBeUndefined()
    expect(await listDrafts(' ')).toEqual([])
    await expect(writeDraft(guest)).rejects.toThrow()
    await expect(removeDraft(guest)).rejects.toThrow()
    expect(createStore).not.toHaveBeenCalled()
  })

  it('isolates exact account, story and chapter scopes, even with delimiters', async () => {
    const first = draft({ userId: 'a:"b', storyId: 'c', chapterId: 'd' })
    const second = draft({ userId: 'a', storyId: '"b:c', chapterId: 'd' })
    const next = draft({ ...first, chapterId: 'd:"next', updatedAt: 200 })
    const adjacentStory = draft({ ...first, storyId: 'c:"next', updatedAt: 50 })
    await Promise.all([first, second, next, adjacentStory].map(writeDraft))

    expect(await readDraft(first)).toEqual(first)
    expect(await readDraft(second)).toEqual(second)
    expect(await readDraft({ ...first, chapterId: 'missing' })).toBeUndefined()
    expect(await listDrafts(first.userId)).toEqual([next, first, adjacentStory])
    expect(vi.mocked(getMany).mock.lastCall?.[0]).not.toContain(slot(second))
    expect(await listDrafts(second.userId)).toEqual([second])
    await removeDraft(first)
    expect(await readDraft(first)).toBeUndefined()
    expect(await listDrafts(first.userId)).toEqual([next, adjacentStory])
    expect(await readDraft(second)).toEqual(second)
  })

  it('accepts newer edits or a version advance, without regressing either counter', async () => {
    const original = draft()
    const newer = draft({ editSeq: 2, title: 'Newer edit' })
    const rebased = { ...newer, baseVersion: 2 }
    await writeDraft(original)
    await Promise.all([writeDraft(newer), writeDraft(original)])
    expect(await readDraft(key)).toEqual(newer)

    await writeDraft(rebased)
    await Promise.all([
      writeDraft(draft({ baseVersion: 3 })),
      writeDraft(draft({ editSeq: 3 })),
      writeDraft({ ...rebased, title: 'Duplicate counters' }),
    ])
    expect(await readDraft(key)).toEqual(rebased)
  })

  it('rejects another writer instead of overwriting its slot', async () => {
    const winner = draft()
    const other = draft({ writerId: 'another', editSeq: 100, baseVersion: 100 })
    const results = await Promise.allSettled([writeDraft(winner), writeDraft(other)])
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
    await removeDraft(other)
    expect(await readDraft(key)).toEqual(winner)
  })

  it('never cleans up a newer edit racing with an earlier save acknowledgement', async () => {
    const saved = draft()
    const newer = draft({ editSeq: 2 })
    await writeDraft(saved)
    await Promise.all([writeDraft(newer), removeDraft(saved)])
    expect(await readDraft(key)).toEqual(newer)

    const newest = draft({ editSeq: 3 })
    await Promise.all([removeDraft(newer), writeDraft(newest)])
    expect(await readDraft(key)).toEqual(newest)
    await removeDraft({ ...newest, editSeq: 4 })
    expect(storage.rows.has(slot())).toBe(false)
    await removeDraft(newest)
  })

  it.each([
    { userId: 'wrong-account' }, { storyId: 'wrong-story' }, { chapterId: 'wrong-chapter' },
    { writerId: '' }, { title: 1 }, { title: '  ' }, { baseVersion: 0 }, { editSeq: -1 },
    { updatedAt: Infinity }, { schemaVersion: -1 }, { content: { type: 'doc', content: [null] } },
  ])('ignores and preserves invalid stored data: %j', async (overrides) => {
    const value = { ...draft(), ...overrides }
    storage.rows.set(slot(), value)
    expect(await readDraft(key)).toBeUndefined()
    expect(await listDrafts(key.userId)).toEqual([])
    await removeDraft(draft())
    await expect(writeDraft(draft())).rejects.toThrow()
    expect(storage.rows.get(slot())).toBe(value)
  })

  it('recovers valid prose larger than the cloud byte limit', async () => {
    const oversized = draft({
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '界'.repeat(170_000) }] }] },
    })
    expect(measureBytes(JSON.stringify(oversized.content))).toBeGreaterThan(CHAPTER_MAX_BYTES)
    await writeDraft(oversized)
    expect(await readDraft(key)).toEqual(oversized)
  })

  it('surfaces storage failures, including quota errors and aborted cleanup', async () => {
    const quota = new DOMException('Storage is full', 'QuotaExceededError')
    vi.mocked(update).mockRejectedValueOnce(quota)
    await expect(writeDraft(draft())).rejects.toBe(quota)
    const unavailable = new Error('IndexedDB unavailable')
    vi.mocked(get).mockRejectedValueOnce(unavailable)
    await expect(readDraft(key)).rejects.toBe(unavailable)
    await writeDraft(draft())
    vi.mocked(getMany).mockRejectedValueOnce(unavailable)
    await expect(listDrafts(key.userId)).rejects.toBe(unavailable)
    storage.abort = unavailable
    await expect(removeDraft(draft())).rejects.toBe(unavailable)
    expect(await readDraft(key)).toEqual(draft())
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChapterDetail, ChapterSaved, ChapterWrite } from '../shared/contracts'
import { DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION, type ProseDocument } from '../shared/document'
import { ChapterSync, recoveryDisposition } from '../src/editor/sync'
import type { DraftKey, RecoveryDraft } from '../src/editor/recovery'
import type { CopyRequest } from '../src/editor/recoveryCopy'
import { StoryApiError } from '../src/library/api'

const key: DraftKey = { userId: 'writer', storyId: 'story', chapterId: 'chapter' }
const remote: ChapterDetail = {
  id: key.chapterId, storyId: key.storyId, volumeId: 'volume', title: 'Chapter 1', position: 1,
  schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 1, updatedAt: 1, content: DEFAULT_DOC,
}
const text = (value: string): ProseDocument => ({
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
})
const saved = (version: number): ChapterSaved => ({ id: key.chapterId, version, updatedAt: Date.now() })
const fixture = (changes: Partial<RecoveryDraft> = {}): RecoveryDraft => ({
  ...key, schemaVersion: DOCUMENT_SCHEMA_VERSION, title: 'Restored title', content: text('Device prose'),
  updatedAt: 5, baseVersion: 1, editSeq: 8, writerId: 'restored-writer', ...changes,
})
const advance = vi.advanceTimersByTimeAsync

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function setup(options: Partial<ConstructorParameters<typeof ChapterSync>[3]> = {}, chapter = remote) {
  const port = {
    writeDraft: vi.fn<(draft: RecoveryDraft) => Promise<void>>().mockResolvedValue(undefined),
    removeDraft: vi.fn<(draft: RecoveryDraft) => Promise<void>>().mockResolvedValue(undefined),
    wasDiscarded: undefined as ((draft: RecoveryDraft) => Promise<boolean>) | undefined,
    put: vi.fn(async (body: ChapterWrite) => saved(body.version + 1)),
    get: vi.fn(async () => chapter),
    onChange: vi.fn(),
    onSaved: vi.fn(),
    onMeasure: vi.fn(),
  }
  const sync = new ChapterSync(key, chapter, port, { online: true, ...options })
  sync.start()
  return {
    sync, port,
    edit: (value: string) => sync.edit({ read: () => text(value) }),
  }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000) })
afterEach(() => { vi.useRealTimers() })

describe('ChapterSync timing', () => {
  it('debounces device/cloud writes independently and throttles routine saves', async () => {
    const { sync, port, edit } = setup()
    edit('A')
    await advance(250)
    edit('AB')
    await advance(299)
    expect(port.writeDraft).not.toHaveBeenCalled()
    await advance(1)
    expect(port.writeDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: text('AB'), editSeq: 2 }))
    expect(sync.state).toMatchObject({ dirty: true, backedUp: true })
    await advance(2699)
    expect(port.put).not.toHaveBeenCalled()
    await advance(1)
    expect(port.put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: text('AB'), version: 1 }))
    expect(sync.state.dirty).toBe(false)
    expect(port.removeDraft).toHaveBeenCalledOnce()

    edit('ABC')
    await advance(14_999)
    expect(port.put).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(port.put).toHaveBeenLastCalledWith(expect.objectContaining({ content: text('ABC'), version: 2 }))
  })

  it('bounds local and remote wait even when typing never idles', async () => {
    const { port, edit } = setup()
    for (let i = 0; i < 120; i++) {
      edit(String(i))
      await advance(250)
      if (i < 5) expect(port.writeDraft).not.toHaveBeenCalled()
      if (i === 5) expect(port.writeDraft).toHaveBeenCalledOnce()
      if (i < 119) expect(port.put).not.toHaveBeenCalled()
    }
    expect(port.put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: text('119') }))
  })

  it('serializes local writes and protects the newest snapshot on immediate flush', async () => {
    const { sync, port, edit } = setup()
    const held = deferred<void>()
    port.writeDraft.mockReturnValueOnce(held.promise)
    edit('first')
    await advance(300)
    edit('second')
    const protectedDraft = sync.protect()
    edit('third')
    await advance(0)
    expect(port.writeDraft).toHaveBeenCalledTimes(1)
    expect(sync.state.backedUp).toBe(false)
    held.resolve()
    expect(await protectedDraft).toBe(true)
    expect(port.writeDraft.mock.calls.map(([draft]) => draft.content)).toEqual(['first', 'second', 'third'].map(text))
    expect(sync.state.backedUp).toBe(true)
  })
})

describe('ChapterSync flush and acknowledgements', () => {
  it('joins the in-flight PUT, never goes clean early, then flushes newer text and title for navigation', async () => {
    const { sync, port, edit } = setup()
    const first = deferred<ChapterSaved>()
    const next = deferred<ChapterSaved>()
    port.put.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
    edit('first')
    await advance(3_000)
    edit('newer')
    sync.edit({ title: 'New chapter title' })
    await advance(300)
    const navigation = sync.flush()
    expect(port.put).toHaveBeenCalledTimes(1)
    first.resolve(saved(2))
    await advance(0)
    expect(sync.state.dirty).toBe(true)
    expect(port.removeDraft).not.toHaveBeenCalled()
    expect(port.writeDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      baseVersion: 2, editSeq: 3, title: 'New chapter title', content: text('newer'),
    }))
    expect(port.put).toHaveBeenLastCalledWith(expect.objectContaining({ version: 2, title: 'New chapter title', content: text('newer') }))
    await advance(30_000)
    expect(port.put).toHaveBeenCalledTimes(2)
    next.resolve(saved(3))
    expect(await navigation).toBe(true)
    expect(sync.state.dirty).toBe(false)
    expect(port.removeDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ editSeq: 3 }))
  })

  it('does not pass navigation after a failed save; discard removes only the owned backup', async () => {
    const { sync, port, edit } = setup()
    port.put.mockRejectedValueOnce(new TypeError('network'))
    edit('kept')
    expect(await sync.flush()).toBe(false)
    expect(sync.state).toMatchObject({ dirty: true, backedUp: true, issue: 'saveError' })
    const [draft] = port.writeDraft.mock.calls[0]
    port.removeDraft.mockRejectedValueOnce(new Error('IDB denied'))
    expect(await sync.discard()).toBe(false)
    expect(sync.state).toMatchObject({ dirty: true, storageFailed: true })
    expect(await sync.discard()).toBe(true)
    expect(port.removeDraft).toHaveBeenLastCalledWith(draft)
    expect(sync.state.dirty).toBe(false)
    await advance(60_000)
    expect(port.put).toHaveBeenCalledTimes(1)
  })

  it('defers retries while applying an explicit keep or discard decision', async () => {
    const { sync, port, edit } = setup()
    port.put.mockRejectedValueOnce(new TypeError('network'))
    edit('do not retry while leaving')
    expect(await sync.flush()).toBe(false)
    sync.hold(true)
    await advance(5_000)
    expect(port.put).toHaveBeenCalledOnce()
    expect(await sync.discard()).toBe(true)
    sync.hold(false)
    await advance(60_000)
    expect(port.put).toHaveBeenCalledOnce()
  })

  it('never acknowledges a mismatched PUT response', async () => {
    const { sync, port, edit } = setup()
    port.put.mockResolvedValueOnce({ ...saved(2), id: 'wrong-chapter' })
    edit('keep this draft')
    expect(await sync.flush()).toBe(false)
    expect(sync.state).toMatchObject({ dirty: true, backedUp: true })
    expect(port.removeDraft).not.toHaveBeenCalled()
    expect(port.onSaved).not.toHaveBeenCalled()
  })

  it('persists on disposal but never updates an unmounted editor from an old response', async () => {
    const { sync, port, edit } = setup()
    const held = deferred<ChapterSaved>()
    port.put.mockReturnValueOnce(held.promise)
    edit('first')
    await advance(3_000)
    edit('last keystroke')
    sync.dispose()
    const notifications = port.onChange.mock.calls.length
    held.resolve(saved(2))
    await advance(30_000)
    expect(port.writeDraft).toHaveBeenLastCalledWith(expect.objectContaining({ content: text('last keystroke') }))
    expect(port.onChange).toHaveBeenCalledTimes(notifications)
    expect(port.onSaved).not.toHaveBeenCalled()
    expect(port.removeDraft).not.toHaveBeenCalled()
  })
})

describe('ChapterSync recovery and conflicts', () => {
  it('does not automatically upload a recovered draft discarded elsewhere without a Web Lock', async () => {
    const { sync, port } = setup({ recovered: fixture(), online: false })
    port.wasDiscarded = async () => true
    sync.setOnline(true)
    await advance(60_000)
    expect(port.put).not.toHaveBeenCalled()
    expect(sync.state).toMatchObject({ dirty: true, backedUp: false, issue: 'conflict' })
    expect(sync.draft()?.content).toEqual(text('Device prose'))
  })

  it('restores title and prose from a matching base after GET and adopts the stored writer', async () => {
    const recovered = fixture()
    expect(recoveryDisposition(remote, recovered)).toBe('restore')
    const { sync, port } = setup({ recovered })
    expect(sync.title).toBe(recovered.title)
    expect(sync.readContent()).toEqual(recovered.content)
    expect(sync.state).toMatchObject({ dirty: true, backedUp: true })
    await advance(3_000)
    expect(port.put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: recovered.title, content: recovered.content }))
    expect(port.removeDraft).toHaveBeenCalledExactlyOnceWith(recovered)
  })

  it('acknowledges an already-committed recovery snapshot only when title and prose match', () => {
    const draft = fixture()
    const chapter = { ...remote, version: 2, content: draft.content, title: draft.title }
    expect(recoveryDisposition(chapter, draft)).toBe('acknowledged')
    expect(recoveryDisposition({ ...chapter, title: remote.title }, draft)).toBe('conflict')
    expect(recoveryDisposition({ ...chapter, content: remote.content }, draft)).toBe('conflict')
    expect(recoveryDisposition(remote, { ...draft, baseVersion: 2 })).toBe('conflict')
  })

  it('keeps a recovered draft on a divergent version and never auto-overwrites', async () => {
    const { sync, port, edit } = setup({ recovered: fixture() }, { ...remote, version: 2 })
    await advance(0)
    expect(sync.state).toMatchObject({ issue: 'conflict', backedUp: true })
    expect(port.writeDraft).toHaveBeenCalledWith(expect.objectContaining({ conflict: true }))
    port.writeDraft.mockClear()
    edit('conflicted but still editable')
    expect(await sync.flush()).toBe(false)
    await advance(120_000)
    expect(port.put).not.toHaveBeenCalled()
    expect(port.writeDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ writerId: 'restored-writer', baseVersion: 1 }))
  })

  it('retries the exact submitted snapshot after a lost response, then sends newer edits', async () => {
    const { sync, port, edit } = setup()
    const orderedDifferently: ProseDocument = { content: text('sent').content, type: 'doc' }
    port.put.mockRejectedValueOnce(new TypeError('response lost'))
      .mockRejectedValueOnce(new StoryApiError(409, 'VERSION_CONFLICT'))
    port.get.mockResolvedValueOnce({ ...remote, version: 2, title: 'New title', content: orderedDifferently })
    sync.edit({ title: 'New title' })
    edit('sent')
    await advance(3_000)
    expect(sync.state.issue).toBe('saveError')
    edit('newer')
    expect(await sync.flush()).toBe(true)
    expect(port.put.mock.calls.map(([body]) => [body.version, body.title, body.content])).toEqual([
      [1, 'New title', text('sent')], [1, 'New title', text('sent')], [2, 'New title', text('newer')],
    ])
    expect(port.get).toHaveBeenCalledOnce()
    expect(sync.state.dirty).toBe(false)
  })

  it('protects true conflict when remote prose matches but the title differs', async () => {
    const { sync, port, edit } = setup()
    port.put.mockRejectedValueOnce(new StoryApiError(409))
    port.get.mockResolvedValueOnce({ ...remote, version: 2, title: 'Server title', content: text('same prose') })
    edit('same prose')
    expect(await sync.flush()).toBe(false)
    expect(sync.state).toMatchObject({ issue: 'conflict', dirty: true, backedUp: true })
    await advance(120_000)
    expect(port.put).toHaveBeenCalledOnce()
    expect(port.removeDraft).not.toHaveBeenCalled()
  })
})

describe('ChapterSync connectivity and failure', () => {
  it('retries temporary errors at bounded backoff and stops until manual retry', async () => {
    const { sync, port, edit } = setup()
    port.put.mockRejectedValue(new StoryApiError(503))
    edit('working through outages')
    await advance(3_000)
    expect(port.put).toHaveBeenCalledOnce()
    for (const [i, delay] of [2_000, 5_000, 15_000, 30_000, 60_000].entries()) {
      await advance(delay - 1)
      expect(port.put).toHaveBeenCalledTimes(i + 1)
      await advance(1)
      expect(port.put).toHaveBeenCalledTimes(i + 2)
    }
    await advance(120_000)
    expect(port.put).toHaveBeenCalledTimes(6)
    port.put.mockResolvedValueOnce(saved(2))
    expect(await sync.flush()).toBe(true)
    expect(port.put).toHaveBeenCalledTimes(7)
  })

  it('keeps writing offline and immediately flushes on reconnection', async () => {
    const { sync, port, edit } = setup({ online: false })
    edit('offline')
    await advance(65_000)
    expect(port.put).not.toHaveBeenCalled()
    expect(sync.state).toMatchObject({ offline: true, backedUp: true, dirty: true })
    sync.setOnline(true)
    await advance(0)
    expect(port.put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: text('offline') }))
    expect(sync.state).toMatchObject({ offline: false, dirty: false })
  })

  it('pauses after a 401 until the owner has reauthenticated', async () => {
    const { sync, port, edit } = setup()
    port.put.mockRejectedValueOnce(new StoryApiError(401))
    edit('private')
    expect(await sync.flush()).toBe(false)
    expect(sync.state).toMatchObject({ issue: 'session', dirty: true, backedUp: true })
    await advance(120_000)
    expect(await sync.flush()).toBe(false)
    expect(port.put).toHaveBeenCalledOnce()
    sync.setAuthorized(true)
    await advance(0)
    expect(port.put).toHaveBeenCalledTimes(2)
    expect(sync.state).toMatchObject({ dirty: false, issue: undefined })
  })

  it('reports IDB failure without claiming device backup, but still allows manual cloud save', async () => {
    const { sync, port, edit } = setup({ storageFailed: true })
    port.writeDraft.mockRejectedValue(new Error('QuotaExceededError'))
    edit('in memory only')
    expect(await sync.protect()).toBe(false)
    expect(sync.state).toMatchObject({ dirty: true, backedUp: false, storageFailed: true })
    expect(sync.readContent()).toEqual(text('in memory only'))
    expect(await sync.flush()).toBe(true)
    expect(port.put).toHaveBeenCalledOnce()
    expect(sync.state.dirty).toBe(false)
  })

  it.each([[400, 'invalidDocument'], [404, 'missing'], [413, 'sizeError'], [403, 'rejected']])(
    'does not retry a terminal %s response', async (status, issue) => {
      const { sync, port, edit } = setup()
      port.put.mockRejectedValueOnce(new StoryApiError(status))
      edit('typed')
      await advance(180_000)
      expect(port.put).toHaveBeenCalledOnce()
      expect(sync.state).toMatchObject({ dirty: true, backedUp: true, issue })
    },
  )

  it('enforces the serialized UTF-8 byte ceiling before attempting PUT without truncating the backup', async () => {
    const { sync, port, edit } = setup()
    const value = 'é'.repeat(250_000)
    edit(value)
    expect(await sync.flush()).toBe(false)
    expect(port.put).not.toHaveBeenCalled()
    expect(port.writeDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: text(value) }))
    expect(sync.state).toMatchObject({ dirty: true, backedUp: true, issue: 'sizeError' })
  })
})

describe('saving a local conflict copy', () => {
  const copyMetadata = (body: CopyRequest) => ({
    id: body.id, title: body.title, schemaVersion: body.schemaVersion, version: 1, position: 2,
    updatedAt: 1, createdAt: 1,
  })

  it('retains the draft on lost response and replays the same UUID and localized title after reload', async () => {
    const diverged = { ...remote, version: 2 }
    const first = setup({ recovered: fixture() }, diverged)
    const submit = vi.fn(async (body: CopyRequest) => copyMetadata(body))
    submit.mockRejectedValueOnce(new Error('Response lost'))
    await expect(first.sync.saveCopy('conflict copy', submit)).rejects.toThrow('Response lost')
    const draft = first.port.writeDraft.mock.lastCall![0]
    expect(draft).toMatchObject({ conflict: true, title: 'Restored title', content: text('Device prose') })
    expect(draft.copyAttempt?.id).toBe(submit.mock.calls[0][0].id)
    expect(first.port.removeDraft).not.toHaveBeenCalled()
    await first.sync.dispose()

    const second = setup({ recovered: draft }, diverged)
    const result = await second.sync.saveCopy('salinan konflik', submit)
    expect(result).toMatchObject({ cleared: true, chapter: { title: 'Restored title (conflict copy)' } })
    expect(submit.mock.calls[1][0]).toEqual(submit.mock.calls[0][0])
    expect(second.sync.state.dirty).toBe(false)
    expect(second.port.removeDraft).toHaveBeenCalledExactlyOnceWith(draft)
    expect(second.port.put).not.toHaveBeenCalled()
  })

  it('does not clear edits made during a copy request', async () => {
    const { sync, port, edit } = setup({ recovered: fixture() }, { ...remote, version: 2 })
    const accepted = deferred<void>()
    const started = deferred<void>()
    const submit = vi.fn(async (body: CopyRequest) => {
      started.resolve()
      await accepted.promise
      return copyMetadata(body)
    })
    const copying = sync.saveCopy('conflict copy', submit)
    await started.promise
    edit('Newer text')
    accepted.resolve()
    expect(await copying).toMatchObject({ cleared: false })
    expect(port.removeDraft).not.toHaveBeenCalled()
    expect(sync.state.dirty).toBe(true)
    expect(await sync.protect()).toBe(true)
    expect(port.writeDraft.mock.lastCall![0]).toMatchObject({ content: text('Newer text'), conflict: true })
    expect(port.writeDraft.mock.lastCall![0].copyAttempt).toBeUndefined()
  })

  it('retains a confirmed copy with the replay ID if local cleanup fails', async () => {
    const { sync, port } = setup({ recovered: fixture() }, { ...remote, version: 2 })
    const submit = vi.fn(async (body: CopyRequest) => copyMetadata(body))
    port.removeDraft.mockRejectedValueOnce(new Error('Storage unavailable'))
    expect(await sync.saveCopy('conflict copy', submit)).toMatchObject({ cleared: false })
    expect(sync.state).toMatchObject({ dirty: true, storageFailed: true })
    expect(await sync.saveCopy('conflict copy', submit)).toMatchObject({ cleared: true })
    expect(submit.mock.calls[1][0].id).toBe(submit.mock.calls[0][0].id)
  })

  it('keeps the local copy usable offline and refuses oversized documents', async () => {
    const { sync, edit } = setup({ recovered: fixture(), online: false }, { ...remote, version: 2 })
    const submit = vi.fn(async (body: CopyRequest) => copyMetadata(body))
    expect(await sync.saveCopy('conflict copy', submit)).toBeUndefined()
    expect(sync.readContent()).toEqual(text('Device prose'))
    sync.setOnline(true)
    edit('x'.repeat(500_001))
    expect(await sync.saveCopy('conflict copy', submit)).toBeUndefined()
    expect(sync.state.dirty).toBe(true)
    expect(submit).not.toHaveBeenCalled()
  })

  it('acknowledges a confirmed copy when the draft existed only in memory', async () => {
    const { sync, port } = setup({ recovered: fixture(), inMemory: true }, { ...remote, version: 2 })
    port.writeDraft.mockRejectedValue(new Error('Storage unavailable'))
    port.removeDraft.mockRejectedValue(new Error('Storage unavailable'))
    expect(await sync.saveCopy('conflict copy', async (body) => copyMetadata(body))).toMatchObject({ cleared: true })
    expect(sync.state).toMatchObject({ dirty: false, storageFailed: true })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireChapterLease, announceSessionSignOut, prepareSessionEditors, watchSessionEditors } from '../src/editor/locks'

type Provider = NonNullable<Parameters<typeof acquireChapterLease>[3]>
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('chapter leases', () => {
  it('keeps an exclusive lease until released, with independent chapter and account scopes', async () => {
    const held = new Set<string>()
    const request = vi.fn<Provider['request']>(async (name, options, use) => {
      expect(options).toEqual({ mode: 'exclusive', ifAvailable: true })
      if (held.has(name)) return use(null)
      held.add(name)
      try { return await use({ name }) } finally { held.delete(name) }
    })
    const provider = { request }
    const first = await acquireChapterLease('owner', 'chapter-1', undefined, provider)
    expect(first?.mode).toBe('exclusive')
    expect(await acquireChapterLease('owner', 'chapter-1', undefined, provider)).toBeUndefined()
    const otherChapter = await acquireChapterLease('owner', 'chapter-2', undefined, provider)
    const otherOwner = await acquireChapterLease('other', 'chapter-1', undefined, provider)
    expect(held).toEqual(new Set(['inku:edit:owner:chapter-1', 'inku:edit:owner:chapter-2', 'inku:edit:other:chapter-1']))
    first?.release()
    await Promise.resolve()
    const takenOver = await acquireChapterLease('owner', 'chapter-1', undefined, provider)
    expect(takenOver?.mode).toBe('exclusive')
    takenOver?.release()
    otherChapter?.release()
    otherOwner?.release()
  })

  it('does not hold a late grant after lifecycle cancellation', async () => {
    const pending = deferred<void>()
    const finished = deferred<void>()
    const provider: Provider = { async request(_, __, use) {
      await pending.promise
      await use({})
      finished.resolve()
    } }
    const abort = new AbortController()
    const acquire = acquireChapterLease('owner', 'chapter', abort.signal, provider)
    abort.abort()
    expect(await acquire).toBeUndefined()
    pending.resolve()
    await finished.promise
  })

  it('falls back only for unavailable APIs, not on contention or unexpected errors', async () => {
    expect((await acquireChapterLease('owner', 'chapter', undefined, null))?.mode).toBe('unsupported')
    const denied = { request: () => Promise.reject(new DOMException('Not permitted', 'SecurityError')) }
    expect((await acquireChapterLease('owner', 'chapter', undefined, denied))?.mode).toBe('unsupported')
    const broken = { request: () => Promise.reject(new Error('Lock failed')) }
    expect(await acquireChapterLease('owner', 'chapter', undefined, broken)).toBeUndefined()
  })
})

class TestChannel {
  static instances = new Set<TestChannel>()
  onmessage?: (event: { data: unknown }) => void
  constructor(private name: string) { TestChannel.instances.add(this) }
  postMessage(data: unknown) {
    for (const channel of TestChannel.instances) {
      if (channel !== this && channel.name === this.name) queueMicrotask(() => channel.onmessage?.({ data }))
    }
  }
  close() { TestChannel.instances.delete(this) }
}

describe('account-scoped sign-out', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); TestChannel.instances.clear() })

  it('requires explicit confirmation when other tabs cannot be contacted', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    expect(await prepareSessionEditors('owner', 'session')).toBe(false)
  })

  it('waits for matching editors to protect changes and delivers sign-out only to their session', async () => {
    vi.stubGlobal('BroadcastChannel', TestChannel)
    vi.useFakeTimers()
    const reply = deferred<boolean>()
    const protect = vi.fn(() => reply.promise)
    const signOut = vi.fn()
    const other = vi.fn(async () => true)
    const unwatch = watchSessionEditors('owner', 'session', protect, signOut)
    const unwatchOther = watchSessionEditors('owner', 'different-session', other, signOut)
    const result = prepareSessionEditors('owner', 'session')
    let completed = false
    void result.then(() => { completed = true })
    await vi.advanceTimersByTimeAsync(250)
    expect(protect).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
    expect(completed).toBe(false)
    reply.resolve(false)
    expect(await result).toBe(false)
    announceSessionSignOut('owner', 'session')
    await Promise.resolve()
    expect(signOut).toHaveBeenCalledOnce()
    unwatch()
    unwatchOther()
  })
})

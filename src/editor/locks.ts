export type ChapterLease = { mode: 'exclusive' | 'unsupported'; release: () => void }

type LockProvider = {
  request(name: string, options: { ifAvailable: true; mode: 'exclusive' },
    callback: (lock: object | null) => Promise<void> | void): Promise<unknown>
}

const lockName = (userId: string, chapterId: string) => `inku:edit:${userId}:${chapterId}`
function browserLocks() {
  try {
    return typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockProvider }).locks
  } catch {
    return undefined
  }
}

/** Undefined means busy (or cancelled), not permission to edit. The caller owns a granted lease. */
export function acquireChapterLease(userId: string, chapterId: string, signal?: AbortSignal,
  provider: LockProvider | null | undefined = browserLocks(),
): Promise<ChapterLease | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  if (!provider) return Promise.resolve({ mode: 'unsupported', release() {} })
  return new Promise((resolve) => {
    let settled = false
    function finish(lease?: ChapterLease) {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', cancel)
      resolve(lease)
    }
    function cancel() { finish() }
    signal?.addEventListener('abort', cancel, { once: true })
    function unavailable(error: unknown) {
      // The browser can expose the API but disallow locks in this context. Unexpected errors
      // fail closed instead of letting two tabs edit through a broken lock provider.
      const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
      finish(name === 'SecurityError' || name === 'NotSupportedError'
        ? { mode: 'unsupported', release() {} } : undefined)
    }
    try {
      void provider.request(lockName(userId, chapterId), { ifAvailable: true, mode: 'exclusive' }, (lock) => {
        if (settled || signal?.aborted || !lock) return finish()
        return new Promise<void>((release) => finish({ mode: 'exclusive', release }))
      }).catch(unavailable)
    } catch (error) {
      unavailable(error)
    }
  })
}

type Signal = { userId: string; sessionId: string; id: string } & (
  { kind: 'prepare' | 'signed-out' } | { kind: 'checking'; editor: string } |
  { kind: 'checked'; editor: string; protected: boolean }
)
type SessionChannel = {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage: (signal: Signal) => void
  close: () => void
}

function openChannel(userId: string) {
  try {
    return new BroadcastChannel(`inku:session:${userId}`) as unknown as SessionChannel
  } catch {
    return undefined
  }
}

function listen(channel: SessionChannel, userId: string, sessionId: string, callback: (signal: Signal) => void) {
  channel.onmessage = ({ data: raw }) => {
    if (!raw || typeof raw !== 'object') return
    const data = raw as Partial<Signal>
    if (data.userId !== userId || data.sessionId !== sessionId || typeof data.id !== 'string') return
    if (data.kind === 'prepare' || data.kind === 'signed-out' ||
        (data.kind === 'checking' && typeof data.editor === 'string') ||
        (data.kind === 'checked' && typeof data.editor === 'string' && typeof data.protected === 'boolean')) callback(data as Signal)
  }
}

export function watchSessionEditors(userId: string, sessionId: string, prepare: () => Promise<boolean>, signedOut: () => void) {
  const channel = openChannel(userId)
  if (!channel) return () => {}
  const editor = crypto.randomUUID()
  let closed = false
  listen(channel, userId, sessionId, (signal) => {
    if (signal.kind === 'signed-out') signedOut()
    if (signal.kind !== 'prepare') return
    channel.postMessage({ ...signal, kind: 'checking', editor } satisfies Signal)
    const report = (protectedDraft: boolean) => {
      if (!closed) channel.postMessage({ ...signal, kind: 'checked', editor, protected: protectedDraft } satisfies Signal)
    }
    void prepare().then(report, () => report(false))
  })
  return () => { closed = true; channel.close() }
}

/** Best-effort discovery; responders get time to finish the same bounded API saves as manual Save. */
export function prepareSessionEditors(userId: string, sessionId: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  const channel = openChannel(userId)
  if (!channel) return Promise.resolve(false)
  const id = crypto.randomUUID()
  return new Promise((resolve) => {
    const waiting = new Set<string>()
    let discovering = true
    let safe = true
    function complete(result: boolean) {
      clearTimeout(discovery)
      clearTimeout(deadline)
      signal?.removeEventListener('abort', cancel)
      channel!.close()
      resolve(result)
    }
    function cancel() { complete(false) }
    const discovery = setTimeout(() => {
      discovering = false
      if (!waiting.size) complete(safe)
    }, 200)
    const deadline = setTimeout(() => complete(false), 18_000)
    signal?.addEventListener('abort', cancel, { once: true })
    listen(channel, userId, sessionId, (peer) => {
      if (peer.id !== id) return
      if (peer.kind === 'checking') waiting.add(peer.editor)
      if (peer.kind === 'checked' && waiting.delete(peer.editor)) {
        safe &&= peer.protected
        if (!discovering && !waiting.size) complete(safe)
      }
    })
    channel.postMessage({ kind: 'prepare', id, userId, sessionId } satisfies Signal)
  })
}

export function announceSessionSignOut(userId: string, sessionId: string) {
  const channel = openChannel(userId)
  channel?.postMessage({ kind: 'signed-out', id: crypto.randomUUID(), userId, sessionId } satisfies Signal)
  channel?.close()
}

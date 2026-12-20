import { normalizeTitle, type ChapterDetail, type ChapterSaved, type ChapterWrite } from '../../shared/contracts'
import { CHAPTER_MAX_BYTES, measureBytes, validateDocument, type ProseDocument } from '../../shared/document'
import { StoryApiError } from '../library/api'
import type { DraftKey, RecoveryDraft } from './recovery'

const LOCAL_IDLE = 300
const LOCAL_MAX_WAIT = 1_500
const CLOUD_IDLE = 3_000
const CLOUD_INTERVAL = 15_000
const CLOUD_MAX_WAIT = 30_000
const BACKOFF = [2_000, 5_000, 15_000, 30_000, 60_000]

export type SyncIssue = 'saveError' | 'rejected' | 'sizeError' | 'invalidDocument' | 'missing' | 'conflict' | 'session'
export type SyncState = {
  dirty: boolean
  backedUp: boolean
  saving: boolean
  offline: boolean
  storageFailed: boolean
  issue?: SyncIssue
}

type Port = {
  writeDraft: (draft: RecoveryDraft) => Promise<void>
  removeDraft: (draft: RecoveryDraft) => Promise<void>
  put: (body: ChapterWrite) => Promise<ChapterSaved>
  get: () => Promise<ChapterDetail>
  onChange: (state: SyncState) => void
  onSaved: (saved: ChapterSaved, title: string) => void
  onMeasure: (bytes: number) => void
}

type Snapshot = { editSeq: number; title: string; read: () => ProseDocument; updatedAt: number }

function equalJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => equalJSON(item, b[i]))
  }
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((key) => Object.hasOwn(y, key) && equalJSON(x[key], y[key]))
}

/** Only use these after an authenticated and validated chapter GET. */
export function recoveryDisposition(remote: ChapterDetail, draft: RecoveryDraft) {
  if (draft.schemaVersion !== remote.schemaVersion) return 'unsupported'
  if (draft.baseVersion === remote.version) return 'restore'
  if (remote.version > draft.baseVersion && draft.title === remote.title && equalJSON(draft.content, remote.content)) return 'acknowledged'
  return 'conflict'
}

function classify(error: unknown): SyncIssue {
  if (!(error instanceof StoryApiError)) return 'saveError'
  const { status, code } = error
  if (status === 401) return 'session'
  if (status === 404) return 'missing'
  if (status === 409) return 'conflict'
  if (status === 413 || code === 'CHAPTER_TOO_LARGE') return 'sizeError'
  if (status === 400 || code === 'VALIDATION') return 'invalidDocument'
  return status >= 500 || status === 429 || status === 408 ? 'saveError' : 'rejected'
}

/** One chapter, with independent serialized streams for IndexedDB and the versioned API. */
export class ChapterSync {
  private latest: Snapshot
  private baseVersion: number
  private acked = 0
  private writerId?: string
  private savedLocal?: { editSeq: number; baseVersion: number }
  private localFlight?: { editSeq: number; baseVersion: number; promise: Promise<boolean> }
  private localTail: Promise<unknown> = Promise.resolve()
  private localTimer?: ReturnType<typeof setTimeout>
  private cloudTimer?: ReturnType<typeof setTimeout>
  private localSince?: number
  private cloudSince?: number
  private lastEdit = 0
  private lastPut = -Infinity
  private retryAt?: number
  private retries = 0
  // A failed transport may already have committed this precise snapshot.
  private uncertain?: RecoveryDraft
  private flight?: Promise<boolean>
  private issue?: SyncIssue
  private storageFailed: boolean
  private online: boolean
  private authorized = true
  private disposed = false
  private held = false
  private suspended = false
  private published?: SyncState

  constructor(private key: DraftKey, private remote: ChapterDetail, private port: Port, options: {
    recovered?: RecoveryDraft
    storageFailed?: boolean
    online: boolean
  }) {
    const { recovered } = options
    this.online = options.online
    this.storageFailed = !!options.storageFailed
    this.latest = recovered
      ? { editSeq: recovered.editSeq, title: recovered.title, read: () => recovered.content, updatedAt: recovered.updatedAt }
      : { editSeq: 0, title: remote.title, read: () => remote.content, updatedAt: remote.updatedAt }
    this.baseVersion = recovered?.baseVersion ?? remote.version
    if (recovered) {
      this.acked = recovered.editSeq - 1
      this.savedLocal = recovered
      this.writerId = recovered.writerId
      this.lastEdit = this.cloudSince = Date.now()
      if (this.baseVersion !== remote.version) this.issue = 'conflict'
    }
  }

  start() {
    this.publish()
    this.scheduleCloud()
  }

  get state(): SyncState {
    return {
      dirty: this.latest.editSeq > this.acked,
      backedUp: this.isLatest(this.savedLocal),
      saving: !!this.flight,
      offline: !this.online,
      storageFailed: this.storageFailed,
      issue: this.authorized ? this.issue : 'session',
    }
  }

  get title() { return this.latest.title }
  get chapterId() { return this.key.chapterId }
  readContent() { return this.latest.read() }

  edit(changes: { title?: string; read?: () => ProseDocument }) {
    if (this.disposed || this.suspended) return
    const now = Date.now()
    this.writerId ??= crypto.randomUUID()
    this.latest = {
      title: changes.title ?? this.latest.title,
      read: changes.read ?? this.latest.read,
      updatedAt: now,
      editSeq: this.latest.editSeq + 1,
    }
    this.lastEdit = now
    this.localSince ??= now
    this.cloudSince ??= now
    if (this.issue === 'sizeError' || this.issue === 'invalidDocument') this.issue = undefined
    this.publish()
    this.scheduleLocal()
    this.scheduleCloud()
  }

  setAuthorized(authorized: boolean) {
    if (this.authorized === authorized || this.disposed) return
    this.authorized = authorized
    this.publish()
    if (authorized) {
      if (this.issue === 'session') this.issue = undefined
      void this.flush()
    } else {
      this.scheduleCloud()
      void this.flushLocal()
    }
  }

  setOnline(online: boolean) {
    if (this.online === online || this.disposed) return
    this.online = online
    this.publish()
    this.scheduleCloud()
    if (online && (this.issue === undefined || this.issue === 'saveError')) void this.flush()
  }

  /** Don't start another PUT while an explicit keep/discard decision is being applied. */
  hold(held: boolean) {
    this.held = held
    this.scheduleCloud()
  }

  flushLocal(): Promise<boolean> {
    clearTimeout(this.localTimer)
    this.localSince = undefined
    if (!this.state.dirty || this.isLatest(this.savedLocal)) return Promise.resolve(true)
    if (this.isLatest(this.localFlight)) return this.localFlight!.promise
    const draft = this.snapshot()
    const promise = this.queueLocal(async () => {
      if (draft.editSeq <= this.acked) return true
      try {
        await this.port.writeDraft(draft)
        this.savedLocal = draft
        this.storageFailed = false
        return true
      } catch {
        this.storageFailed = true
        return false
      } finally {
        this.publish()
      }
    })
    this.localFlight = { editSeq: draft.editSeq, baseVersion: draft.baseVersion, promise }
    void promise.then(() => { if (this.localFlight?.promise === promise) this.localFlight = undefined })
    return promise
  }

  /** Wait for the current (not merely the first queued) backup before leaving the editor. */
  async protect() {
    while (this.state.dirty && !this.state.backedUp) {
      if (!await this.flushLocal()) return false
    }
    return true
  }

  /** Save, blur and navigation bypass routine timing; join a PUT, then send newer edits if needed. */
  async flush() {
    void this.flushLocal()
    clearTimeout(this.cloudTimer)
    this.retries = 0
    this.retryAt = undefined
    while (!this.disposed && this.state.dirty) {
      if (!this.flight && !this.canSave()) return false
      if (!await (this.flight ?? this.send())) return false
    }
    return !this.state.dirty
  }

  /** Stop autosave while deleting the owned backup, without deleting another writer's draft. */
  async discard() {
    this.suspended = true
    clearTimeout(this.cloudTimer)
    clearTimeout(this.localTimer)
    try {
      await this.flight
      if (!this.state.dirty) return true
      const draft = this.snapshot()
      if (!await this.remove(draft)) return false
      this.acked = this.latest.editSeq
      this.savedLocal = undefined
      this.publish()
      return true
    } finally {
      this.suspended = false
      this.scheduleCloud()
    }
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.cloudTimer)
    // Edits capture an immutable ProseMirror node, so this remains safe after the view is destroyed.
    void this.flushLocal()
  }

  private snapshot(): RecoveryDraft {
    return {
      ...this.key,
      editSeq: this.latest.editSeq,
      title: this.latest.title,
      content: this.latest.read(),
      schemaVersion: this.remote.schemaVersion,
      baseVersion: this.baseVersion,
      updatedAt: this.latest.updatedAt,
      writerId: this.writerId!,
    }
  }

  private isLatest(snapshot?: { editSeq: number; baseVersion: number }) {
    return !!snapshot && snapshot.editSeq === this.latest.editSeq && snapshot.baseVersion === this.baseVersion
  }

  private publish() {
    if (this.disposed) return
    const next = this.state
    if (!this.published || (Object.keys(next) as (keyof SyncState)[]).some((key) => next[key] !== this.published![key])) {
      this.published = next
      this.port.onChange(next)
    }
  }

  private queueLocal<T>(action: () => Promise<T>) {
    const result = this.localTail.then(action)
    this.localTail = result.catch(() => undefined)
    return result
  }

  private remove(draft: RecoveryDraft) {
    return this.queueLocal(async () => {
      try {
        await this.port.removeDraft(draft)
        this.storageFailed = false
        return true
      } catch {
        this.storageFailed = true
        return false
      } finally {
        this.publish()
      }
    })
  }

  private scheduleLocal() {
    clearTimeout(this.localTimer)
    if (this.localSince === undefined || this.suspended) return
    const due = Math.min(this.lastEdit + LOCAL_IDLE, this.localSince + LOCAL_MAX_WAIT)
    this.localTimer = setTimeout(() => void this.flushLocal(), Math.max(0, due - Date.now()))
  }

  private canSave() {
    return this.online && this.authorized && !this.held && !this.suspended && (!this.issue || this.issue === 'saveError')
  }

  private scheduleCloud() {
    clearTimeout(this.cloudTimer)
    if (this.disposed || !this.state.dirty || this.flight || !this.canSave()) return
    if (this.issue === 'saveError' && this.retryAt === undefined) return
    const due = this.retryAt ?? Math.max(
      this.lastPut + CLOUD_INTERVAL,
      Math.min(this.lastEdit + CLOUD_IDLE, (this.cloudSince ?? this.lastEdit) + CLOUD_MAX_WAIT),
    )
    this.cloudTimer = setTimeout(() => {
      if (!this.disposed && !this.flight && this.canSave() && this.state.dirty) void this.send()
    }, Math.max(0, due - Date.now()))
  }

  private send() {
    clearTimeout(this.cloudTimer)
    const flight = this.attempt().finally(() => {
      this.flight = undefined
      this.publish()
      this.scheduleCloud()
    })
    this.flight = flight
    this.publish()
    return flight
  }

  private async attempt() {
    const draft = this.uncertain ?? this.snapshot()
    const size = measureBytes(JSON.stringify(draft.content))
    if (draft.editSeq === this.latest.editSeq) this.port.onMeasure(size)
    if (size > CHAPTER_MAX_BYTES || !validateDocument(draft.content) || !normalizeTitle(draft.title)) {
      this.issue = size > CHAPTER_MAX_BYTES ? 'sizeError' : 'invalidDocument'
      return false
    }
    this.lastPut = Date.now()
    if (draft.editSeq === this.latest.editSeq) this.cloudSince = undefined
    const { baseVersion: version, schemaVersion, title, content } = draft
    try {
      let saved: ChapterSaved
      try {
        saved = await this.port.put({ version, schemaVersion, title, content })
        if (saved.id !== this.key.chapterId || saved.version !== version + 1) throw new Error('Unexpected save response')
      } catch (error) {
        if (this.disposed || !this.authorized || classify(error) !== 'conflict') throw error
        const remote = await this.port.get()
        if (remote.id !== this.key.chapterId || remote.storyId !== this.key.storyId ||
            remote.schemaVersion !== schemaVersion || remote.version <= version || remote.title !== title ||
            !equalJSON(remote.content, content)) throw error
        saved = remote
      }
      if (!this.authorized || this.disposed) return false
      this.uncertain = undefined
      this.acked = draft.editSeq
      this.baseVersion = saved.version
      this.issue = undefined
      this.retries = 0
      this.retryAt = undefined
      this.port.onSaved(saved, title)
      // Rebase a newer backup without opening a gap in local recovery.
      if (this.state.dirty) void this.flushLocal()
      else void this.remove(draft)
      return true
    } catch (error) {
      if (this.disposed) return false
      const issue = this.issue = classify(error)
      if (issue === 'saveError' || issue === 'session') this.uncertain = draft
      else this.uncertain = undefined
      this.retryAt = undefined
      if (issue === 'saveError' && this.retries < BACKOFF.length) this.retryAt = Date.now() + BACKOFF[this.retries++]
      if (issue === 'session') this.setAuthorized(false)
      return false
    }
  }
}

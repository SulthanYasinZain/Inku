import { createStore, get, getMany, keys } from 'idb-keyval'
import { normalizeTitle } from '../../shared/contracts'
import { DOCUMENT_SCHEMA_VERSION, validateDocument, type ProseDocument } from '../../shared/document'

export type DraftKey = { userId: string; storyId: string; chapterId: string }
export type RecoveryDraft = DraftKey & {
  title: string
  content: ProseDocument
  schemaVersion: number
  baseVersion: number
  editSeq: number
  updatedAt: number
  writerId: string
  conflict?: true
  copyAttempt?: { id: string; title: string }
}

let recoveryStore: ReturnType<typeof createStore> | undefined
const store = () => recoveryStore ??= createStore('inku-recovery', 'drafts')

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function integerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function validKey(key: DraftKey) {
  return nonempty(key.userId) && nonempty(key.storyId) && nonempty(key.chapterId)
}

function slotKey({ userId, storyId, chapterId }: DraftKey) {
  return JSON.stringify([userId, storyId, chapterId])
}

function validDraft(value: unknown, slot: string): value is RecoveryDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const draft = value as Partial<RecoveryDraft>
  return nonempty(draft.userId) && nonempty(draft.storyId) && nonempty(draft.chapterId)
    && slotKey({ userId: draft.userId, storyId: draft.storyId, chapterId: draft.chapterId }) === slot
    && nonempty(draft.writerId) && normalizeTitle(draft.title) !== undefined
    && draft.schemaVersion === DOCUMENT_SCHEMA_VERSION && integerAtLeast(draft.baseVersion, 1)
    && integerAtLeast(draft.editSeq, 0) && integerAtLeast(draft.updatedAt, 0)
    && (draft.conflict === undefined || draft.conflict === true)
    && (draft.copyAttempt === undefined || (draft.copyAttempt !== null && nonempty(draft.copyAttempt.id)
      && nonempty(draft.copyAttempt.title) && normalizeTitle(draft.copyAttempt.title) === draft.copyAttempt.title))
    // The cloud byte ceiling doesn't apply to drafts needed for recovery.
    && validateDocument(draft.content)
}

export async function readDraft(key: DraftKey): Promise<RecoveryDraft | undefined> {
  if (!validKey(key)) return
  const slot = slotKey(key)
  const draft = await get<unknown>(slot, store())
  if (validDraft(draft, slot)) return draft
}

/** Store an unsynced snapshot. The caller must only pass dirty edits. */
export async function writeDraft(draft: RecoveryDraft): Promise<void> {
  return storeDraft(draft)
}

// Without Web Locks two tabs can adopt the same writer and then independently advance
// its sequence. Compare the last observed slot inside each read/write transaction.
export function fallbackDraftStore(previous?: RecoveryDraft) {
  function check(current: unknown) {
    if (current !== undefined && (!previous || JSON.stringify(current) !== JSON.stringify(previous))) {
      throw new Error('Recovery draft changed in another tab')
    }
  }
  return {
    async writeDraft(draft: RecoveryDraft) {
      await storeDraft(draft, check)
      previous = draft
    },
    async removeDraft(draft: RecoveryDraft) {
      await removeDraft(draft, check)
      previous = undefined
    },
    discardDraft: (draft: RecoveryDraft) => discardDraft(draft, check),
    wasDiscarded: async (draft: RecoveryDraft) => (await get(markerKey(draft), store())) === true,
  }
}

async function storeDraft(draft: RecoveryDraft, check?: (current: unknown) => void): Promise<void> {
  const slot = slotKey(draft)
  if (!validDraft(draft, slot)) throw new TypeError('Invalid recovery draft')

  await changeSlot(draft, (current, objectStore, discarded) => {
    if (discarded) throw new Error('Recovery draft was discarded')
    check?.(current)
    if (current !== undefined) {
      if (!validDraft(current, slot)) throw new Error('Invalid stored recovery draft')
      if (current.writerId !== draft.writerId) throw new Error('Recovery draft belongs to another writer')
      if (draft.editSeq < current.editSeq || draft.baseVersion < current.baseVersion) return
      if (draft.editSeq === current.editSeq && draft.baseVersion === current.baseVersion) {
        // Upgrade metadata without an equal-generation writer replacing the stored manuscript.
        if ((!draft.conflict || current.conflict) && (!draft.copyAttempt || current.copyAttempt)) return
        if (draft.title !== current.title || JSON.stringify(draft.content) !== JSON.stringify(current.content)) {
          throw new Error('Recovery draft changed')
        }
        objectStore.put({ ...current, conflict: current.conflict ?? draft.conflict, copyAttempt: current.copyAttempt ?? draft.copyAttempt }, slot)
        return
      }
    }
    objectStore.put(draft, slot)
  })
}

const markerKey = (draft: RecoveryDraft) => JSON.stringify([null, draft.userId, draft.storyId, draft.chapterId, draft.writerId])

type SlotStore = Parameters<Parameters<ReturnType<typeof createStore>>[1]>[0]

function changeSlot<T>(draft: RecoveryDraft, change: (current: unknown, store: SlotStore, discarded: boolean) => T) {
  if (!validKey(draft) || !nonempty(draft.writerId) || !integerAtLeast(draft.editSeq, 0)) {
    throw new TypeError('Invalid recovery draft identity')
  }
  const slot = slotKey(draft)
  return store()('readwrite', (objectStore) => new Promise<T>((resolve, reject) => {
    const transaction = objectStore.transaction
    let result: T
    transaction.oncomplete = () => resolve(result)
    transaction.onabort = () => reject(transaction.error)
    const marker = objectStore.get(markerKey(draft))
    const request = objectStore.get(slot)
    request.onsuccess = () => {
      try {
        result = change(request.result, objectStore, marker.result === true)
      } catch (error) {
        reject(error)
        transaction.abort()
      }
    }
  }))
}

export async function removeDraft(draft: RecoveryDraft, check?: (current: unknown) => void): Promise<void> {
  const slot = slotKey(draft)
  await changeSlot(draft, (current, objectStore) => {
    check?.(current)
    if (validDraft(current, slot) && current.writerId === draft.writerId && current.editSeq <= draft.editSeq) {
      objectStore.delete(slot)
    }
  })
}

/** A prose-free marker prevents an old tab from recreating an explicitly discarded generation. */
export function discardDraft(draft: RecoveryDraft, check?: (current: unknown) => void) {
  const slot = slotKey(draft)
  return changeSlot(draft, (current, objectStore) => {
    check?.(current)
    if (current !== undefined && (!validDraft(current, slot) || current.writerId !== draft.writerId || current.editSeq > draft.editSeq)) {
      return false
    }
    objectStore.put(true, markerKey(draft))
    objectStore.delete(slot)
    return true
  })
}

export async function listDrafts(userId: string): Promise<RecoveryDraft[]> {
  if (!nonempty(userId)) return []
  const recovery = store()
  const prefix = `${JSON.stringify([userId]).slice(0, -1)},`
  // Select keys before reading values so other accounts' manuscripts are not loaded.
  const slots = (await keys(recovery)).filter((key): key is string => typeof key === 'string' && key.startsWith(prefix))
  if (!slots.length) return []
  const drafts = await getMany<unknown>(slots, recovery)
  return drafts.flatMap((draft, index) => validDraft(draft, slots[index]) && draft.userId === userId ? [draft] : [])
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

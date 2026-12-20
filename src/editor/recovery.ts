import { createStore, get, getMany, keys, update } from 'idb-keyval'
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
  const slot = slotKey(draft)
  if (!validDraft(draft, slot)) throw new TypeError('Invalid recovery draft')

  await update<unknown>(slot, (current) => {
    if (current === undefined) return draft
    if (!validDraft(current, slot)) throw new Error('Invalid stored recovery draft')
    if (current.writerId !== draft.writerId) throw new Error('Recovery draft belongs to another writer')
    if (draft.editSeq < current.editSeq || draft.baseVersion < current.baseVersion
      || (draft.editSeq === current.editSeq && draft.baseVersion === current.baseVersion)) return current
    return draft
  }, store())
}

export async function removeDraft(draft: RecoveryDraft): Promise<void> {
  if (!validKey(draft) || !nonempty(draft.writerId) || !integerAtLeast(draft.editSeq, 0)) {
    throw new TypeError('Invalid recovery draft identity')
  }
  const slot = slotKey(draft)
  await store()('readwrite', (objectStore) => new Promise<void>((resolve, reject) => {
    const transaction = objectStore.transaction
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    const request = objectStore.get(slot)
    request.onsuccess = () => {
      const current: unknown = request.result
      // Check and delete within the same transaction; a separate delete could remove a new edit.
      if (validDraft(current, slot) && current.writerId === draft.writerId && current.editSeq <= draft.editSeq) {
        objectStore.delete(slot)
      }
    }
  }))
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


import { Hono } from 'hono'
import {
  DECK_BODY_LIMIT, parseDeckDraft, type DeckDraft, type DeckEntry,
} from '../shared/decks'
import { apiError, mutation, readJsonObject, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const approvePath = '/api/stories/:storyId/deck/approve'
const entryFields = 'id, story_id AS storyId, kind, name, summary, details_json AS detailsJson, version, created_at AS createdAt, updated_at AS updatedAt'
const scopedEntryFields = 'e.id, e.story_id AS storyId, e.kind, e.name, e.summary, e.details_json AS detailsJson, e.version, e.created_at AS createdAt, e.updated_at AS updatedAt'

type EntryRow = Omit<DeckEntry, 'details'> & { detailsJson: string }
type ChapterRow = { version: number }

export type ApproveRequest = { chapterId: string; chapterVersion: number; draft: DeckDraft }
export type ApproveResult = { entry: DeckEntry } | { duplicate: DeckEntry }

function toEntry({ detailsJson, ...entry }: EntryRow): DeckEntry {
  return { ...entry, details: JSON.parse(detailsJson) as DeckEntry['details'] }
}

// The approve body is exact: no extra keys may ride along with the draft, and
// the draft itself reuses the strict deck contract (kind-specific details).
export function parseApproveRequest(value: unknown): ApproveRequest | undefined {
  if (typeof value !== 'object' || value === null) return
  try {
    if (Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
      || Reflect.ownKeys(value).length !== 3) return
    const fields = {} as Record<'chapterId' | 'chapterVersion' | 'draft', unknown>
    for (const key of ['chapterId', 'chapterVersion', 'draft'] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return
      fields[key] = descriptor.value
    }
    const { chapterId, chapterVersion, draft: rawDraft } = fields
    if (typeof chapterId !== 'string' || chapterId.length !== 36 || !uuid.test(chapterId)) return
    if (typeof chapterVersion !== 'number' || !Number.isSafeInteger(chapterVersion) || chapterVersion < 1) return
    const draft = parseDeckDraft(rawDraft)
    if (!draft) return
    return { chapterId, chapterVersion, draft }
  } catch {
    // Reflection can throw on malformed inputs such as revoked proxies.
    return undefined
  }
}

routes.post(approvePath, ...mutation(DECK_BODY_LIMIT), async (c) => {
  const storyId = c.req.param('storyId')
  if (!uuid.test(storyId)) return apiError(c, 'NOT_FOUND')
  const body = parseApproveRequest(readJsonObject(c))
  if (!body) return apiError(c, 'VALIDATION')
  const { chapterId, chapterVersion, draft } = body
  const { kind, name, summary, details } = draft
  const { DB } = c.env
  const now = Date.now()

  // One batch, one transaction: the conditional insert rechecks ownership,
  // the saved chapter version, and the normalized-name duplicate guard at
  // write time; the reads classify every outcome that did not insert.
  // lower(trim(...)) is SQLite's normalization; parseDeckDraft already
  // trimmed the incoming name, and stored names are trimmed on write.
  const [created, chapterState, duplicateState] = await DB.batch<EntryRow | ChapterRow>([
    DB.prepare(`
      INSERT INTO deck_entries (id, story_id, kind, name, summary, details_json, version, created_at, updated_at)
      SELECT ?1, s.id, ?2, ?3, ?4, ?5, 1, ?6, ?6
      FROM stories s
      JOIN volumes v ON v.story_id = s.id
      JOIN chapters ch ON ch.volume_id = v.id AND ch.id = ?7
      WHERE s.id = ?8 AND s.user_id = ?9 AND ch.version = ?10
        AND NOT EXISTS (
          SELECT 1 FROM deck_entries e
          WHERE e.story_id = s.id AND e.kind = ?2 AND lower(trim(e.name)) = lower(trim(?3))
        )
      RETURNING ${entryFields}
    `).bind(crypto.randomUUID(), kind, name, summary, JSON.stringify(details), now, chapterId, storyId, c.var.userId, chapterVersion),
    DB.prepare(`
      SELECT ch.version AS version
      FROM stories s
      JOIN volumes v ON v.story_id = s.id
      JOIN chapters ch ON ch.volume_id = v.id AND ch.id = ?3
      WHERE s.id = ?1 AND s.user_id = ?2
    `).bind(storyId, c.var.userId, chapterId),
    DB.prepare(`
      SELECT ${scopedEntryFields} FROM deck_entries e
      WHERE e.story_id = ?1 AND e.kind = ?2 AND lower(trim(e.name)) = lower(trim(?3))
        AND EXISTS (SELECT 1 FROM stories s WHERE s.id = e.story_id AND s.user_id = ?4)
      ORDER BY e.id LIMIT 1
    `).bind(storyId, kind, name, c.var.userId),
  ])

  const row = created.results[0] as EntryRow | undefined
  if (row) return c.json({ entry: toEntry(row) }, 201)

  const chapter = chapterState.results[0] as ChapterRow | undefined
  if (!chapter) return apiError(c, 'NOT_FOUND')
  if (chapter.version !== chapterVersion) return apiError(c, 'VERSION_CONFLICT', chapter.version)

  const duplicate = duplicateState.results[0] as EntryRow | undefined
  if (duplicate) return c.json({ duplicate: toEntry(duplicate) }, 200)

  // The insert, chapter state, and duplicate guard were read in one batch, so
  // reaching here means the snapshot changed across the classification.
  return apiError(c, 'VERSION_CONFLICT', chapter.version)
})

export default routes

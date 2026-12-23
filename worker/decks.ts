import { Hono } from 'hono'
import { DECK_BODY_LIMIT, isDeckKind, parseDeckDelete, parseDeckDraft, parseDeckUpdate, type DeckEntry } from '../shared/decks'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const deckPath = '/api/stories/:storyId/deck'
const entryPath = '/api/stories/:storyId/deck/:entryId'
const pageSize = 24
const entryFields = 'id, story_id AS storyId, kind, name, summary, details_json AS detailsJson, version, created_at AS createdAt, updated_at AS updatedAt'
const entryScope = 'id = ? AND story_id = ? AND EXISTS (SELECT 1 FROM stories WHERE id = deck_entries.story_id AND user_id = ?)'

type EntryRow = Omit<DeckEntry, 'details'> & { detailsJson: string }
type EntryState = Pick<DeckEntry, 'version' | 'kind'>
type PageRow = (EntryRow & { hasMore: number }) | { id: null }

function toEntry({ detailsJson, ...entry }: EntryRow): DeckEntry {
  return { ...entry, details: JSON.parse(detailsJson) as DeckEntry['details'] }
}

routes.get(deckPath, requireSession, async (c) => {
  const storyId = c.req.param('storyId')
  if (!uuid.test(storyId)) return apiError(c, 'NOT_FOUND')
  const params = new URL(c.req.url).searchParams
  const kinds = params.getAll('kind')
  const cursors = params.getAll('after')
  const [kind] = kinds
  const [after] = cursors
  if (kinds.length !== 1 || !isDeckKind(kind) || cursors.length > 1 || (after !== undefined && !uuid.test(after))) {
    return apiError(c, 'VALIDATION')
  }

  // The extra index key does not read entry details. Keep the owned story row even on an empty page.
  const { results: rows } = await c.env.DB.prepare(`
    WITH owned_story AS (
      SELECT id FROM stories WHERE id = ?1 AND user_id = ?2
    ), page_keys AS MATERIALIZED (
      SELECT e.id FROM owned_story s JOIN deck_entries e ON e.story_id = s.id
      WHERE e.kind = ?3 AND e.id > ?4 ORDER BY e.id LIMIT ?5 + 1
    ), page AS MATERIALIZED (
      SELECT id FROM page_keys ORDER BY id LIMIT ?5
    )
    SELECT e.id, e.story_id AS storyId, e.kind, e.name, e.summary, e.details_json AS detailsJson,
      e.version, e.created_at AS createdAt, e.updated_at AS updatedAt,
      (SELECT count(*) FROM page_keys) > ?5 AS hasMore
    FROM owned_story s LEFT JOIN page p ON true
    LEFT JOIN deck_entries e ON e.story_id = s.id AND e.id = p.id
    ORDER BY p.id
  `).bind(storyId, c.var.userId, kind, after ?? '', pageSize).all<PageRow>()
  const last = rows.at(-1)
  if (!last) return apiError(c, 'NOT_FOUND')
  const entries = rows.flatMap((row) => {
    if (row.id === null) return []
    const { hasMore: _hasMore, ...entry } = row
    return [toEntry(entry)]
  })
  return c.json({ entries, nextCursor: last.id !== null && last.hasMore ? last.id : null })
})

routes.get(entryPath, requireSession, async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const row = await c.env.DB.prepare(`SELECT ${entryFields} FROM deck_entries WHERE ${entryScope}`)
    .bind(entryId, storyId, c.var.userId).first<EntryRow>()
  if (!row) return apiError(c, 'NOT_FOUND')
  return c.json({ entry: toEntry(row) })
})

routes.post(deckPath, ...mutation(DECK_BODY_LIMIT), async (c) => {
  const storyId = c.req.param('storyId')
  if (!uuid.test(storyId)) return apiError(c, 'NOT_FOUND')
  const draft = parseDeckDraft(readJsonObject(c))
  if (!draft) return apiError(c, 'VALIDATION')
  const { kind, name, summary, details } = draft
  const now = Date.now()
  const row = await c.env.DB.prepare(`
    INSERT INTO deck_entries (id, story_id, kind, name, summary, details_json, version, created_at, updated_at)
    SELECT ?, id, ?, ?, ?, ?, 1, ?, ? FROM stories WHERE id = ? AND user_id = ?
    RETURNING ${entryFields}
  `).bind(crypto.randomUUID(), kind, name, summary, JSON.stringify(details), now, now, storyId, c.var.userId)
    .first<EntryRow>()
  if (!row) return apiError(c, 'NOT_FOUND')
  return c.json({ entry: toEntry(row) }, 201)
})

routes.put(entryPath, ...mutation(DECK_BODY_LIMIT), async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const draft = parseDeckUpdate(readJsonObject(c))
  if (!draft) return apiError(c, 'VALIDATION')
  const { kind, name, summary, details, version } = draft
  const { DB } = c.env
  const scope = [entryId, storyId, c.var.userId]
  // Classify failed writes against the same transactional state, without exposing foreign entries.
  const [saved, state] = await DB.batch<EntryRow | EntryState>([
    DB.prepare(`
      UPDATE deck_entries SET name = ?, summary = ?, details_json = ?, updated_at = ?, version = version + 1
      WHERE ${entryScope} AND kind = ? AND version = ?
      RETURNING ${entryFields}
    `).bind(name, summary, JSON.stringify(details), Date.now(), ...scope, kind, version),
    DB.prepare(`SELECT kind, version FROM deck_entries WHERE ${entryScope}`).bind(...scope),
  ])
  const row = saved.results[0] as EntryRow | undefined
  if (row) return c.json({ entry: toEntry(row) })
  const current = state.results[0]
  if (!current) return apiError(c, 'NOT_FOUND')
  if (current.kind !== kind) return apiError(c, 'VALIDATION')
  return apiError(c, 'VERSION_CONFLICT', current.version)
})

routes.delete(entryPath, ...mutation(DECK_BODY_LIMIT), async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const draft = parseDeckDelete(readJsonObject(c))
  if (!draft) return apiError(c, 'VALIDATION')
  const { DB } = c.env
  const scope = [entryId, storyId, c.var.userId]
  const [deleted, state] = await DB.batch<{ version: number }>([
    DB.prepare(`DELETE FROM deck_entries WHERE ${entryScope} AND version = ?`).bind(...scope, draft.version),
    DB.prepare(`SELECT version FROM deck_entries WHERE ${entryScope}`).bind(...scope),
  ])
  if (deleted.meta.changes > 0) return c.body(null, 204)
  const current = state.results[0]
  return current ? apiError(c, 'VERSION_CONFLICT', current.version) : apiError(c, 'NOT_FOUND')
})

export default routes

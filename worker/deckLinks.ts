import { Hono } from 'hono'
import { parseDeckLink, type DeckLink } from '../shared/decks'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const linksPath = '/api/stories/:storyId/deck/:entryId/links'
const pageSize = 24
const linkFields = 'l.id, l.source_id AS sourceId, l.target_id AS targetId, l.label, other.name AS otherName, other.kind AS otherKind'

routes.get(linksPath, requireSession, async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const cursors = new URL(c.req.url).searchParams.getAll('after')
  const [after] = cursors
  if (cursors.length > 1 || (after !== undefined && !uuid.test(after))) return apiError(c, 'VALIDATION')

  // Keep the owned entry in the result even when there are no links on this page.
  const { results } = await c.env.DB.prepare(`
    WITH owned_entry AS (
      SELECT e.id, e.story_id FROM deck_entries e JOIN stories s ON s.id = e.story_id
      WHERE e.story_id = ?1 AND e.id = ?2 AND s.user_id = ?3
    ), page AS (
      SELECT l.id AS id, l.source_id, l.target_id, l.label, l.target_id AS other_id
      FROM owned_entry e JOIN deck_links l ON l.story_id = e.story_id AND l.source_id = e.id
      WHERE l.id > ?4
      UNION ALL
      SELECT l.id AS id, l.source_id, l.target_id, l.label, l.source_id AS other_id
      FROM owned_entry e JOIN deck_links l ON l.story_id = e.story_id AND l.target_id = e.id
      WHERE l.id > ?4
      ORDER BY id LIMIT ?5
    )
    SELECT ${linkFields}
    FROM owned_entry e LEFT JOIN page l ON true
    LEFT JOIN deck_entries other ON other.story_id = e.story_id AND other.id = l.other_id
    ORDER BY l.id
  `).bind(storyId, entryId, c.var.userId, after ?? '', pageSize + 1).all<DeckLink | { id: null }>()
  if (!results.length) return apiError(c, 'NOT_FOUND')
  const links = results.slice(0, pageSize).filter((row): row is DeckLink => row.id !== null)
  return c.json({ links, nextCursor: results.length > pageSize ? links[pageSize - 1].id : null })
})

routes.post(linksPath, ...mutation(), async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const input = parseDeckLink(readJsonObject(c))
  if (!input || !uuid.test(input.targetId) || input.targetId === entryId) return apiError(c, 'VALIDATION')

  const { DB } = c.env
  const { targetId, label } = input
  const userId = c.var.userId
  const id = crypto.randomUUID()
  // Both statements run in one transaction so a replay also returns the stored link.
  const [created, selected] = await DB.batch<DeckLink>([
    DB.prepare(`
      INSERT INTO deck_links (id, story_id, source_id, target_id, label, created_at)
      SELECT ?1, s.id, source.id, target.id, ?2, ?3
      FROM stories s
      JOIN deck_entries source ON source.story_id = s.id AND source.id = ?4
      JOIN deck_entries target ON target.story_id = s.id AND target.id = ?5
      WHERE s.id = ?6 AND s.user_id = ?7 AND source.id <> target.id
      ON CONFLICT (story_id, source_id, target_id, label) DO NOTHING
    `).bind(id, label, Date.now(), entryId, targetId, storyId, userId),
    DB.prepare(`
      SELECT ${linkFields}
      FROM deck_links l JOIN stories s ON s.id = l.story_id
      JOIN deck_entries other ON other.story_id = l.story_id AND other.id = l.target_id
      WHERE l.story_id = ? AND s.user_id = ? AND l.source_id = ? AND l.target_id = ? AND l.label = ?
    `).bind(storyId, userId, entryId, targetId, label),
  ])
  const link = selected.results[0]
  if (!link) return apiError(c, 'NOT_FOUND')
  return c.json({ link }, created.meta.changes === 1 ? 201 : 200)
})

routes.delete(`${linksPath}/:linkId`, ...mutation(), async (c) => {
  const { storyId, entryId, linkId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId) || !uuid.test(linkId)) return apiError(c, 'NOT_FOUND')
  if (c.var.mutationBody?.byteLength) return apiError(c, 'VALIDATION')
  const { meta } = await c.env.DB.prepare(`
    DELETE FROM deck_links WHERE id = ? AND story_id = ?
      AND (source_id = ? OR target_id = ?)
      AND EXISTS (SELECT 1 FROM stories s WHERE s.id = deck_links.story_id AND s.user_id = ?)
  `).bind(linkId, storyId, entryId, entryId, c.var.userId).run()
  if (meta.changes === 0) return apiError(c, 'NOT_FOUND')
  return c.body(null, 204)
})

export default routes

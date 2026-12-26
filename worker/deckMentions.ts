import { Hono } from 'hono'
import { DOCUMENT_SCHEMA_VERSION, validateDocument } from '../shared/document'
import { mentionQuote, parseMentionInput, type DeckMention, type MentionPage } from '../shared/mentions'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const mentionsPath = '/api/stories/:storyId/deck/:entryId/mentions'
const pageSize = 24
const mentionFields = `
  m.id, m.entry_id AS entryId, m.volume_id AS volumeId, m.chapter_id AS chapterId,
  m.chapter_version AS chapterVersion, m.start_block AS startBlock, m.start_offset AS startOffset,
  m.end_block AS endBlock, m.end_offset AS endOffset, m.quote, m.created_at AS createdAt,
  v.title AS volumeTitle, ch.title AS chapterTitle, ch.version <> m.chapter_version AS stale
`
const sourceScope = `
  FROM stories s JOIN deck_entries e ON e.story_id = s.id AND e.id = ?2
  JOIN volumes v ON v.story_id = s.id AND v.id = ?4
  JOIN chapters ch ON ch.volume_id = v.id AND ch.id = ?5
`
const sourceOwner = 's.id = ?1 AND s.user_id = ?3'

type MentionRow = Omit<DeckMention, 'stale'> & { stale: number }
type SourceRow = { version: number; schemaVersion: number; contentJson: string }
type WriteRow = (MentionRow | { id: null }) & { currentVersion: number; schemaVersion: number }

function toMention({ stale, ...mention }: MentionRow): DeckMention {
  return { ...mention, stale: Boolean(stale) }
}

routes.get(mentionsPath, requireSession, async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const cursors = new URL(c.req.url).searchParams.getAll('after')
  const [after] = cursors
  if (cursors.length > 1 || (after !== undefined && (after.length !== 36 || !uuid.test(after)))) {
    return apiError(c, 'VALIDATION')
  }

  // The owned entry survives an empty page; only chapter metadata is projected.
  const { results } = await c.env.DB.prepare(`
    WITH owned_entry AS (
      SELECT e.id, e.story_id FROM deck_entries e JOIN stories s ON s.id = e.story_id
      WHERE e.story_id = ?1 AND e.id = ?2 AND s.user_id = ?3
    ), page AS (
      SELECT m.* FROM owned_entry e JOIN deck_mentions m ON m.story_id = e.story_id AND m.entry_id = e.id
      WHERE m.id > ?4 ORDER BY m.id LIMIT ?5
    )
    SELECT ${mentionFields}
    FROM owned_entry e LEFT JOIN page m ON true
    LEFT JOIN volumes v ON v.story_id = e.story_id AND v.id = m.volume_id
    LEFT JOIN chapters ch ON ch.volume_id = v.id AND ch.id = m.chapter_id
    ORDER BY m.id
  `).bind(storyId, entryId, c.var.userId, after ?? '', pageSize + 1).all<MentionRow | { id: null }>()
  if (!results.length) return apiError(c, 'NOT_FOUND')
  const mentions = results.slice(0, pageSize).flatMap((row) => row.id === null ? [] : [toMention(row)])
  return c.json<MentionPage>({ mentions, nextCursor: results.length > pageSize ? mentions[pageSize - 1].id : null })
})

routes.post(mentionsPath, ...mutation(), async (c) => {
  const { storyId, entryId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId)) return apiError(c, 'NOT_FOUND')
  const input = parseMentionInput(readJsonObject(c))
  if (!input) return apiError(c, 'VALIDATION')
  const { volumeId, chapterId, chapterVersion, startBlock, startOffset, endBlock, endOffset } = input
  const { DB } = c.env
  const scope = [storyId, entryId, c.var.userId, volumeId, chapterId]
  const source = await DB.prepare(`
    SELECT ch.version, ch.schema_version AS schemaVersion, ch.content_json AS contentJson
    ${sourceScope} WHERE ${sourceOwner}
  `).bind(...scope).first<SourceRow>()
  if (!source) return apiError(c, 'NOT_FOUND')
  if (source.version !== chapterVersion) return apiError(c, 'VERSION_CONFLICT', source.version)
  if (source.schemaVersion !== DOCUMENT_SCHEMA_VERSION) return apiError(c, 'VALIDATION')
  const document: unknown = JSON.parse(source.contentJson)
  const quote = validateDocument(document) ? mentionQuote(document, input) : undefined
  if (!quote) return apiError(c, 'VALIDATION')

  const target = [...scope, chapterVersion, startBlock, startOffset, endBlock, endOffset]
  // Recheck scope and snapshot version on write; classify replays and races in the same batch.
  const [created, selected] = await DB.batch<WriteRow>([
    DB.prepare(`
      INSERT INTO deck_mentions (
        story_id, entry_id, volume_id, chapter_id, chapter_version, start_block, start_offset,
        end_block, end_offset, id, quote, created_at
      )
      SELECT s.id, e.id, v.id, ch.id, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
      ${sourceScope} WHERE ${sourceOwner} AND ch.version = ?6 AND ch.schema_version = ?14
      ON CONFLICT (
        story_id, entry_id, volume_id, chapter_id, chapter_version, start_block, start_offset, end_block, end_offset
      ) DO NOTHING
    `).bind(...target, crypto.randomUUID(), quote, Date.now(), source.schemaVersion),
    DB.prepare(`
      SELECT ${mentionFields}, ch.version AS currentVersion, ch.schema_version AS schemaVersion
      ${sourceScope}
      LEFT JOIN deck_mentions m ON m.story_id = s.id AND m.entry_id = e.id
        AND m.volume_id = v.id AND m.chapter_id = ch.id AND m.chapter_version = ?6
        AND m.start_block = ?7 AND m.start_offset = ?8 AND m.end_block = ?9 AND m.end_offset = ?10
      WHERE ${sourceOwner}
    `).bind(...target),
  ])
  const row = selected.results[0]
  if (!row) return apiError(c, 'NOT_FOUND')
  const { currentVersion, schemaVersion, ...mention } = row
  if (currentVersion !== chapterVersion) return apiError(c, 'VERSION_CONFLICT', currentVersion)
  if (schemaVersion !== source.schemaVersion || mention.id === null) return apiError(c, 'VALIDATION')
  return c.json({ mention: toMention(mention) }, created.meta.changes === 1 ? 201 : 200)
})

routes.delete(`${mentionsPath}/:mentionId`, ...mutation(), async (c) => {
  const { storyId, entryId, mentionId } = c.req.param()
  if (!uuid.test(storyId) || !uuid.test(entryId) || !uuid.test(mentionId)) return apiError(c, 'NOT_FOUND')
  if (c.var.mutationBody?.byteLength) return apiError(c, 'VALIDATION')
  const { meta } = await c.env.DB.prepare(`
    DELETE FROM deck_mentions WHERE id = ? AND story_id = ? AND entry_id = ?
      AND EXISTS (SELECT 1 FROM stories s WHERE s.id = deck_mentions.story_id AND s.user_id = ?)
  `).bind(mentionId, storyId, entryId, c.var.userId).run()
  if (!meta.changes) return apiError(c, 'NOT_FOUND')
  return c.body(null, 204)
})

export default routes

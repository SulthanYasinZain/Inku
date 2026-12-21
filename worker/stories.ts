import { Hono, type Context } from 'hono'
import {
  normalizeTitle, STORY_COVER_COLORS, STORY_LIMIT, type ChapterMetadata, type StoryChanges,
  type StoryCoverColor, type StoryExportPage, type StoryMetadata, type StorySummary, type VolumeMetadata, type VolumeOutline,
} from '../shared/contracts'
import { DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION } from '../shared/document'
import { apiError, hasJsonType, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const storyFields = 'id, title, cover_color AS coverColor, slot, created_at AS createdAt, updated_at AS updatedAt'
const emptyChapter = JSON.stringify(DEFAULT_DOC)
const exportPageSize = 4

type ExportChapter = StoryExportPage['chapters'][number]
type ExportRow = (Omit<ExportChapter, 'content'> & { contentJson: string; hasMore: number }) | { id: null }

function readChanges(c: Context<ApiEnv>): StoryChanges | undefined {
  const body = readJsonObject(c)
  if (!body) return
  const changes: StoryChanges = {}
  if ('title' in body) {
    const title = normalizeTitle(body.title)
    if (!title) return
    changes.title = title
  }
  if ('coverColor' in body) {
    if (typeof body.coverColor !== 'string' || !STORY_COVER_COLORS.includes(body.coverColor as StoryCoverColor)) return
    changes.coverColor = body.coverColor as StoryCoverColor
  }
  return changes
}

routes.get('/api/stories', requireSession, async (c) => {
  const { results: stories } = await c.env.DB.prepare(`
    SELECT ${storyFields},
      (SELECT count(*) FROM volumes WHERE story_id = stories.id) AS volumeCount,
      (SELECT count(*) FROM chapters c JOIN volumes v ON v.id = c.volume_id
        WHERE v.story_id = stories.id) AS chapterCount
    FROM stories WHERE user_id = ? ORDER BY updated_at DESC, slot ASC
  `).bind(c.var.userId).all<StorySummary>()
  return c.json({ stories, limit: STORY_LIMIT })
})

routes.post('/api/stories', ...mutation(), async (c) => {
  const changes = readChanges(c)
  if (!changes) return apiError(c, 'VALIDATION')

  const { DB } = c.env
  const userId = c.var.userId
  const [storyId, volumeId, chapterId] = Array.from({ length: 3 }, () => crypto.randomUUID())
  const now = Date.now()
  const volume: VolumeMetadata = {
    id: volumeId, position: 1, title: 'Volume 1', createdAt: now, updatedAt: now,
  }
  const chapter: ChapterMetadata = {
    id: chapterId, position: 1, title: 'Chapter 1', schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 1,
    createdAt: now, updatedAt: now,
  }

  // D1 serializes writes. Choose the first free slot inside the INSERT, not a separate read.
  // With no free slot, nothing is returned and the fresh parent IDs don't exist, so both
  // child statements are no-ops. Any failed insert rolls back the entire batch.
  const [created] = await DB.batch<StoryMetadata>([
    DB.prepare(`
      WITH slots(slot) AS (VALUES (1), (2), (3), (4), (5))
      INSERT INTO stories (id, user_id, slot, title, created_at, updated_at, cover_color)
      SELECT ?1, ?2, slots.slot, ?3, ?4, ?4, ?5 FROM slots
      WHERE NOT EXISTS (SELECT 1 FROM stories WHERE user_id = ?2 AND slot = slots.slot)
      ORDER BY slots.slot LIMIT 1
      RETURNING ${storyFields}
    `).bind(storyId, userId, changes.title ?? 'Untitled', now, changes.coverColor ?? 'stone'),
    DB.prepare(`
      INSERT INTO volumes (id, story_id, position, title, created_at, updated_at)
      SELECT ?, id, ?, ?, ?, ? FROM stories WHERE id = ? AND user_id = ? AND changes() = 1
    `).bind(volumeId, volume.position, volume.title, now, now, storyId, userId),
    DB.prepare(`
      INSERT INTO chapters (id, volume_id, position, title, content_json, schema_version, version, created_at, updated_at)
      SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM volumes WHERE id = ? AND story_id = ? AND changes() = 1
    `).bind(chapterId, chapter.position, chapter.title, emptyChapter, chapter.schemaVersion,
      chapter.version, now, now, volumeId, storyId),
  ])
  const story = created.results[0]
  if (!story) return apiError(c, 'STORY_LIMIT')
  return c.json({
    story: { ...story, volumeCount: 1, chapterCount: 1, volumes: [{ ...volume, chapterCount: 1, chapters: [chapter] }] },
  }, 201)
})

routes.get('/api/stories/:id', requireSession, async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const { DB } = c.env
  const userId = c.var.userId
  const [storyResult, volumeResult, chapterResult] = await DB.batch<
    StoryMetadata | VolumeMetadata | (ChapterMetadata & { volumeId: string })
  >([
    DB.prepare(`SELECT ${storyFields} FROM stories WHERE id = ? AND user_id = ?`).bind(id, userId),
    DB.prepare(`
      SELECT v.id, v.title, v.position, v.created_at AS createdAt, v.updated_at AS updatedAt
      FROM volumes v JOIN stories s ON s.id = v.story_id
      WHERE s.id = ? AND s.user_id = ? ORDER BY v.position
    `).bind(id, userId),
    DB.prepare(`
      SELECT c.id, c.title, c.position, c.schema_version AS schemaVersion, c.version,
        c.created_at AS createdAt, c.updated_at AS updatedAt, c.volume_id AS volumeId
      FROM chapters c JOIN volumes v ON v.id = c.volume_id JOIN stories s ON s.id = v.story_id
      WHERE s.id = ? AND s.user_id = ? ORDER BY v.position, c.position
    `).bind(id, userId),
  ])
  const story = storyResult.results[0] as StoryMetadata | undefined
  if (!story) return apiError(c, 'NOT_FOUND')
  const volumes = (volumeResult.results as VolumeMetadata[])
    .map((volume): VolumeOutline => ({ ...volume, chapterCount: 0, chapters: [] }))
  const byId = new Map(volumes.map((volume) => [volume.id, volume]))
  for (const { volumeId, ...chapter } of chapterResult.results as (ChapterMetadata & { volumeId: string })[]) {
    const volume = byId.get(volumeId)
    if (volume) {
      volume.chapters.push(chapter)
      volume.chapterCount++
    }
  }
  return c.json({ story: { ...story, volumeCount: volumes.length, chapterCount: chapterResult.results.length, volumes } })
})

routes.get('/api/stories/:id/export', requireSession, async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')

  const cursors = new URL(c.req.url).searchParams.getAll('cursor')
  const [cursor] = cursors
  if (cursors.length > 1 || (cursor !== undefined && !/^[1-9]\d{0,15}:[1-9]\d{0,15}$/.test(cursor))) {
    return apiError(c, 'VALIDATION')
  }
  const [volumePosition, chapterPosition] = (cursor ?? '0:0').split(':').map(Number)
  if (!Number.isSafeInteger(volumePosition) || !Number.isSafeInteger(chapterPosition)) return apiError(c, 'VALIDATION')

  // Find up to five keys without reading prose, then fetch content for the first four only.
  // The owned story survives the left join on an empty page; missing or foreign stories don't.
  const { results: rows } = await c.env.DB.prepare(`
    WITH owned_story AS (
      SELECT id FROM stories WHERE id = ?1 AND user_id = ?2
    ), page_keys AS MATERIALIZED (
      SELECT v.id AS volumeId, v.position AS volumePosition, c.position
      FROM owned_story s JOIN volumes v ON v.story_id = s.id JOIN chapters c ON c.volume_id = v.id
      WHERE v.position >= ?3 AND c.position > CASE WHEN v.position = ?3 THEN ?4 ELSE 0 END
      ORDER BY v.position, c.position LIMIT ?5 + 1
    ), page AS MATERIALIZED (
      SELECT volumeId, volumePosition, position FROM page_keys
      ORDER BY volumePosition, position LIMIT ?5
    )
    SELECT c.id, s.id AS storyId, p.volumeId, p.volumePosition, p.position, c.title,
      c.schema_version AS schemaVersion, c.version, c.updated_at AS updatedAt, c.content_json AS contentJson,
      (SELECT count(*) FROM page_keys) > ?5 AS hasMore
    FROM owned_story s LEFT JOIN page p ON true
    LEFT JOIN chapters c ON c.volume_id = p.volumeId AND c.position = p.position
    ORDER BY p.volumePosition, p.position
  `).bind(id, c.var.userId, volumePosition, chapterPosition, exportPageSize).all<ExportRow>()
  const last = rows.at(-1)
  if (!last) return apiError(c, 'NOT_FOUND')
  const page: StoryExportPage = {
    chapters: rows.flatMap((row) => {
      if (row.id === null) return []
      const { contentJson, hasMore: _hasMore, ...chapter } = row
      return [{ ...chapter, content: JSON.parse(contentJson) as ExportChapter['content'] }]
    }),
    nextCursor: last.id !== null && last.hasMore ? `${last.volumePosition}:${last.position}` : null,
  }
  return c.json(page)
})

routes.patch('/api/stories/:id', ...mutation(), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const changes = readChanges(c)
  if (!changes || (changes.title === undefined && changes.coverColor === undefined)) return apiError(c, 'VALIDATION')
  const story = await c.env.DB.prepare(`
    UPDATE stories SET title = COALESCE(?, title), cover_color = COALESCE(?, cover_color), updated_at = ?
    WHERE id = ? AND user_id = ? RETURNING ${storyFields}
  `).bind(changes.title ?? null, changes.coverColor ?? null, Date.now(), id, c.var.userId).first<StoryMetadata>()
  if (!story) return apiError(c, 'NOT_FOUND')
  return c.json({ story })
})

routes.delete('/api/stories/:id', ...mutation(), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  // DELETE needs no body. If one is sent, the same size and media type rules apply.
  if (c.var.mutationBody?.byteLength && !hasJsonType(c)) return apiError(c, 'VALIDATION')
  const { meta } = await c.env.DB.prepare('DELETE FROM stories WHERE id = ? AND user_id = ?')
    .bind(id, c.var.userId).run()
  if (meta.changes === 0) return apiError(c, 'NOT_FOUND')
  return c.body(null, 204)
})

export default routes

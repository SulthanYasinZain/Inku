import { Hono } from 'hono'
import {
  CHAPTER_HISTORY_LIMIT, normalizeTitle, type ChapterDetail, type ChapterMetadata, type ChapterSaved,
  type VolumeMetadata,
} from '../shared/contracts'
import {
  CHAPTER_MAX_BYTES, DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument,
} from '../shared/document'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const volumeFields = 'id, position, title, created_at AS createdAt, updated_at AS updatedAt'
const newChapterFields = `${volumeFields}, schema_version AS schemaVersion, version`
const chapterOwner = `SELECT 1 FROM volumes v JOIN stories s ON s.id = v.story_id
  WHERE v.id = chapters.volume_id AND s.user_id = ?`
const emptyChapter = JSON.stringify(DEFAULT_DOC)

routes.post('/api/stories/:id/volumes', ...mutation(), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const body = readJsonObject(c)
  const title = normalizeTitle(body?.title)
  if (!body || ('title' in body && !title)) return apiError(c, 'VALIDATION')

  // Pick the position inside the write, so concurrent appends cannot pick the same slot.
  const volume = await c.env.DB.prepare(`
    INSERT INTO volumes (id, story_id, position, title, created_at, updated_at)
    SELECT ?1, story_id, next_position, COALESCE(?2, 'Volume ' || next_position), ?3, ?3
    FROM (
      SELECT s.id AS story_id,
        COALESCE((SELECT MAX(position) FROM volumes WHERE story_id = s.id), 0) + 1 AS next_position
      FROM stories s WHERE s.id = ?4 AND s.user_id = ?5
    )
    RETURNING ${volumeFields}
  `).bind(crypto.randomUUID(), title ?? null, Date.now(), id, c.var.userId).first<VolumeMetadata>()
  return volume ? c.json({ volume }, 201) : apiError(c, 'NOT_FOUND')
})

routes.patch('/api/volumes/:id', ...mutation(), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const title = normalizeTitle(readJsonObject(c)?.title)
  if (!title) return apiError(c, 'VALIDATION')

  const volume = await c.env.DB.prepare(`
    UPDATE volumes SET title = ?, updated_at = ?
    WHERE id = ? AND EXISTS (SELECT 1 FROM stories s WHERE s.id = volumes.story_id AND s.user_id = ?)
    RETURNING ${volumeFields}
  `).bind(title, Date.now(), id, c.var.userId).first<VolumeMetadata>()
  return volume ? c.json({ volume }) : apiError(c, 'NOT_FOUND')
})

routes.post('/api/volumes/:id/chapters', ...mutation(), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const body = readJsonObject(c)
  const title = normalizeTitle(body?.title)
  if (!body || ('title' in body && !title)) return apiError(c, 'VALIDATION')

  const chapter = await c.env.DB.prepare(`
    INSERT INTO chapters (id, volume_id, position, title, content_json, schema_version, version, created_at, updated_at)
    SELECT ?1, volume_id, next_position, COALESCE(?2, 'Chapter ' || next_position), ?3, ?4, 1, ?5, ?5
    FROM (
      SELECT v.id AS volume_id,
        COALESCE((SELECT MAX(position) FROM chapters WHERE volume_id = v.id), 0) + 1 AS next_position
      FROM volumes v JOIN stories s ON s.id = v.story_id WHERE v.id = ?6 AND s.user_id = ?7
    )
    RETURNING ${newChapterFields}
  `).bind(crypto.randomUUID(), title ?? null, emptyChapter, DOCUMENT_SCHEMA_VERSION, Date.now(), id, c.var.userId)
    .first<ChapterMetadata>()
  return chapter ? c.json({ chapter }, 201) : apiError(c, 'NOT_FOUND')
})

routes.post('/api/volumes/:id/chapters/recover', ...mutation(600_000), async (c) => {
  const volumeId = c.req.param('id')
  if (!uuid.test(volumeId)) return apiError(c, 'NOT_FOUND')
  const body = readJsonObject(c)
  if (!body) return apiError(c, 'VALIDATION')
  const { id, schemaVersion, content } = body
  const title = normalizeTitle(body.title)
  if (typeof id !== 'string' || !uuid.test(id) || !title || schemaVersion !== DOCUMENT_SCHEMA_VERSION
    || !validateDocument(content)) return apiError(c, 'VALIDATION')
  const json = JSON.stringify(content)
  if (measureBytes(json) > CHAPTER_MAX_BYTES) return apiError(c, 'CHAPTER_TOO_LARGE')

  const { DB } = c.env
  const inserted = await DB.prepare(`
    INSERT INTO chapters (id, volume_id, position, title, content_json, schema_version, version, created_at, updated_at)
    SELECT ?1, v.id, COALESCE((SELECT MAX(position) FROM chapters WHERE volume_id = v.id), 0) + 1,
      ?2, ?3, ?4, 1, ?5, ?5
    FROM volumes v JOIN stories s ON s.id = v.story_id WHERE v.id = ?6 AND s.user_id = ?7
    ON CONFLICT(id) DO NOTHING
    RETURNING ${newChapterFields}
  `).bind(id, title, json, schemaVersion, Date.now(), volumeId, c.var.userId).first<ChapterMetadata>()
  if (inserted) return c.json({ chapter: inserted }, 201)

  // A caller can retry a lost response, but an ID collision never changes or exposes another chapter.
  const existing = await DB.prepare(`
    SELECT ${newChapterFields}, content_json = ?1 AS sameContent
    FROM chapters WHERE id = ?2 AND volume_id = ?3 AND EXISTS (${chapterOwner})
  `).bind(json, id, volumeId, c.var.userId).first<ChapterMetadata & { sameContent: number }>()
  if (!existing) return apiError(c, 'NOT_FOUND')
  const { sameContent, ...chapter } = existing
  if (chapter.version !== 1 || chapter.title !== title || chapter.schemaVersion !== schemaVersion || !sameContent) {
    return apiError(c, 'VERSION_CONFLICT', chapter.version)
  }
  return c.json({ chapter })
})

routes.get('/api/chapters/:id', requireSession, async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const row = await c.env.DB.prepare(`
    SELECT c.id, c.volume_id AS volumeId, s.id AS storyId, c.position, c.title,
      c.schema_version AS schemaVersion, c.version, c.updated_at AS updatedAt, c.content_json AS contentJson
    FROM chapters c JOIN volumes v ON v.id = c.volume_id JOIN stories s ON s.id = v.story_id
    WHERE c.id = ? AND s.user_id = ?
  `).bind(id, c.var.userId).first<Omit<ChapterDetail, 'content'> & { contentJson: string }>()
  if (!row) return apiError(c, 'NOT_FOUND')
  const { contentJson, ...chapter } = row
  return c.json({ ...chapter, content: JSON.parse(contentJson) })
})

routes.put('/api/chapters/:id', ...mutation(600_000), async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const body = readJsonObject(c)
  if (!body) return apiError(c, 'VALIDATION')
  const { version, schemaVersion = DOCUMENT_SCHEMA_VERSION, content } = body
  const title = normalizeTitle(body.title)
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1
    || schemaVersion !== DOCUMENT_SCHEMA_VERSION || ('title' in body && !title)) {
    return apiError(c, 'VALIDATION')
  }
  // Serialize only after checking the shape (and thus bounding nesting).
  if (!validateDocument(content)) return apiError(c, 'VALIDATION')
  const json = JSON.stringify(content)
  if (measureBytes(json) > CHAPTER_MAX_BYTES) return apiError(c, 'CHAPTER_TOO_LARGE')

  const { DB } = c.env
  // Archive the replaced snapshot and update the chapter in one transaction.
  // Both statements are guarded by the same version and ownership predicates,
  // so a stale or foreign write cannot create history. Retention is bounded
  // and also only runs when this exact save succeeded.
  const [, saved] = await DB.batch<ChapterSaved>([
    DB.prepare(`
      INSERT INTO chapter_versions (chapter_id, version, title, content_json, schema_version, created_at, updated_at)
      SELECT c.id, c.version, c.title, c.content_json, c.schema_version, c.created_at, c.updated_at
      FROM chapters c
      JOIN volumes v ON v.id = c.volume_id
      JOIN stories s ON s.id = v.story_id
      WHERE c.id = ? AND c.version = ? AND s.user_id = ?
      ON CONFLICT (chapter_id, version) DO NOTHING
    `).bind(id, version, c.var.userId),
    DB.prepare(`
      UPDATE chapters SET version = version + 1, updated_at = ?, content_json = ?,
        schema_version = ?, title = COALESCE(?, title)
      WHERE id = ? AND version = ? AND EXISTS (${chapterOwner})
      RETURNING id, version, updated_at AS updatedAt
    `).bind(Date.now(), json, schemaVersion, title ?? null, id, version, c.var.userId),
    DB.prepare(`
      DELETE FROM chapter_versions
      WHERE chapter_id = ?1
        AND changes() = 1
        AND EXISTS (
          SELECT 1 FROM chapters c
          JOIN volumes v ON v.id = c.volume_id
          JOIN stories s ON s.id = v.story_id
          WHERE c.id = ?1 AND c.version = ?2 AND s.user_id = ?3
        )
        AND version NOT IN (
          SELECT version FROM chapter_versions WHERE chapter_id = ?1 ORDER BY version DESC LIMIT ?4
        )
    `).bind(id, version + 1, c.var.userId, CHAPTER_HISTORY_LIMIT),
  ])
  const row = saved.results[0]
  if (row) return c.json(row)

  const current = await DB.prepare(`SELECT version FROM chapters WHERE id = ? AND EXISTS (${chapterOwner})`)
    .bind(id, c.var.userId).first<number>('version')
  return current === null ? apiError(c, 'NOT_FOUND') : apiError(c, 'VERSION_CONFLICT', current)
})

export default routes

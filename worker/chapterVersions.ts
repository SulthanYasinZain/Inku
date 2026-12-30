import { Hono } from 'hono'
import {
  CHAPTER_HISTORY_LIMIT, type ChapterRestored, type ChapterSaved, type ChapterVersionDetail,
  type ChapterVersionList, type ChapterVersionSummary,
} from '../shared/contracts'
import {
  CHAPTER_MAX_BYTES, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument,
} from '../shared/document'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()

type VersionSummaryRow = {
  version: number
  title: string
  schemaVersion: number
  createdAt: number
  updatedAt: number
  current: number
}
type VersionDetailRow = VersionSummaryRow & { contentJson: string }

const listSql = `
  SELECT c.version, c.title, c.schema_version AS schemaVersion, c.created_at AS createdAt,
    c.updated_at AS updatedAt, 1 AS current
  FROM chapters c
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  WHERE c.id = ?1 AND s.user_id = ?2
  UNION ALL
  SELECT cv.version, cv.title, cv.schema_version AS schemaVersion, cv.created_at AS createdAt,
    cv.updated_at AS updatedAt, 0 AS current
  FROM chapter_versions cv
  JOIN chapters c ON c.id = cv.chapter_id
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  WHERE cv.chapter_id = ?1 AND s.user_id = ?2 AND cv.version < c.version
  ORDER BY version DESC
  LIMIT ?3
`

const detailSql = `
  SELECT c.version, c.title, c.schema_version AS schemaVersion, c.created_at AS createdAt,
    c.updated_at AS updatedAt, c.content_json AS contentJson, 1 AS current
  FROM chapters c
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  WHERE c.id = ?1 AND c.version = ?2 AND s.user_id = ?3
  UNION ALL
  SELECT cv.version, cv.title, cv.schema_version AS schemaVersion, cv.created_at AS createdAt,
    cv.updated_at AS updatedAt, cv.content_json AS contentJson, 0 AS current
  FROM chapter_versions cv
  JOIN chapters c ON c.id = cv.chapter_id
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  WHERE cv.chapter_id = ?1 AND cv.version = ?2 AND cv.version < c.version AND s.user_id = ?3
  LIMIT 1
`

function toSummary(row: VersionSummaryRow): ChapterVersionSummary {
  return {
    version: row.version,
    title: row.title,
    schemaVersion: row.schemaVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    current: row.current === 1,
  }
}

type RestoreSourceRow = {
  version: number
  title: string
  schemaVersion: number
  contentJson: string
  currentVersion: number
  storyId: string
  volumeId: string
  position: number
}

const chapterOwner = `SELECT 1 FROM volumes v JOIN stories s ON s.id = v.story_id
  WHERE v.id = chapters.volume_id AND s.user_id = ?`
const restoreSourceSql = `
  SELECT cv.version, cv.title, cv.schema_version AS schemaVersion, cv.content_json AS contentJson,
    c.version AS currentVersion, s.id AS storyId, c.volume_id AS volumeId, c.position
  FROM chapter_versions cv
  JOIN chapters c ON c.id = cv.chapter_id
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  WHERE cv.chapter_id = ?1 AND cv.version = ?2 AND s.user_id = ?3 AND cv.version < c.version
`

function parseVersion(raw: string | undefined) {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return
  const version = Number(raw)
  return Number.isSafeInteger(version) ? version : undefined
}

routes.get('/api/chapters/:id/versions', requireSession, async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const { results } = await c.env.DB.prepare(listSql)
    .bind(id, c.var.userId, CHAPTER_HISTORY_LIMIT + 1).all<VersionSummaryRow>()
  const current = results.find((row) => row.current === 1)
  if (!current) return apiError(c, 'NOT_FOUND')
  return c.json({
    currentVersion: current.version,
    versions: results.map(toSummary),
  } satisfies ChapterVersionList)
})

routes.get('/api/chapters/:id/versions/:version', requireSession, async (c) => {
  const id = c.req.param('id')
  if (!uuid.test(id)) return apiError(c, 'NOT_FOUND')
  const version = parseVersion(c.req.param('version'))
  if (!version) return apiError(c, 'NOT_FOUND')
  const row = await c.env.DB.prepare(detailSql)
    .bind(id, version, c.var.userId).first<VersionDetailRow>()
  if (!row) return apiError(c, 'NOT_FOUND')
  let content: unknown
  try {
    content = JSON.parse(row.contentJson)
  } catch {
    return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  }
  if (!validateDocument(content)) return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  const { contentJson: _contentJson, ...summary } = row
  return c.json({
    ...toSummary(summary),
    content,
  } satisfies ChapterVersionDetail)
})

routes.post('/api/chapters/:id/versions/:version/restore', ...mutation(), async (c) => {
  const id = c.req.param('id')
  const targetVersion = parseVersion(c.req.param('version'))
  if (!uuid.test(id) || !targetVersion) return apiError(c, 'NOT_FOUND')
  const body = readJsonObject(c)
  if (!body) return apiError(c, 'VALIDATION')
  const expectedVersion = body.version
  if (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return apiError(c, 'VALIDATION')
  }

  const { DB } = c.env
  const source = await DB.prepare(restoreSourceSql)
    .bind(id, targetVersion, c.var.userId).first<RestoreSourceRow>()
  if (!source) return apiError(c, 'NOT_FOUND')
  if (expectedVersion !== source.currentVersion) return apiError(c, 'VERSION_CONFLICT', source.currentVersion)

  let content: unknown
  try {
    content = JSON.parse(source.contentJson)
  } catch {
    return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  }
  if (source.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !validateDocument(content)) {
    return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  }
  const json = JSON.stringify(content)
  if (measureBytes(json) > CHAPTER_MAX_BYTES) return apiError(c, 'DEPENDENCY_UNAVAILABLE')

  const now = Date.now()
  // Restore is explicit and additive: archive the current saved version, write
  // the chosen snapshot as a new current version, and prune only when that
  // exact guarded update succeeds. Restored content becomes current even if
  // retention later drops the oldest archived entry.
  const [, saved] = await DB.batch<ChapterSaved>([
    DB.prepare(`
      INSERT INTO chapter_versions (chapter_id, version, title, content_json, schema_version, created_at, updated_at)
      SELECT c.id, c.version, c.title, c.content_json, c.schema_version, c.created_at, c.updated_at
      FROM chapters c
      JOIN volumes v ON v.id = c.volume_id
      JOIN stories s ON s.id = v.story_id
      WHERE c.id = ? AND c.version = ? AND s.user_id = ?
        AND EXISTS (
          SELECT 1 FROM chapter_versions cv
          WHERE cv.chapter_id = c.id AND cv.version = ? AND cv.version < c.version
        )
      ON CONFLICT (chapter_id, version) DO NOTHING
    `).bind(id, expectedVersion, c.var.userId, targetVersion),
    DB.prepare(`
      UPDATE chapters SET version = version + 1, updated_at = ?, title = ?, content_json = ?, schema_version = ?
      WHERE id = ? AND version = ? AND EXISTS (${chapterOwner})
        AND EXISTS (
          SELECT 1 FROM chapter_versions cv
          WHERE cv.chapter_id = chapters.id AND cv.version = ? AND cv.version < chapters.version
        )
      RETURNING id, version, updated_at AS updatedAt
    `).bind(now, source.title, json, source.schemaVersion, id, expectedVersion, c.var.userId, targetVersion),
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
    `).bind(id, expectedVersion + 1, c.var.userId, CHAPTER_HISTORY_LIMIT),
  ])
  const row = saved.results[0]
  if (row) {
    return c.json({
      id: row.id,
      storyId: source.storyId,
      volumeId: source.volumeId,
      position: source.position,
      title: source.title,
      schemaVersion: source.schemaVersion,
      version: row.version,
      updatedAt: row.updatedAt,
      content,
      restoredFrom: targetVersion,
    } satisfies ChapterRestored)
  }

  const current = await DB.prepare(`SELECT version FROM chapters WHERE id = ? AND EXISTS (${chapterOwner})`)
    .bind(id, c.var.userId).first<number>('version')
  return current === null ? apiError(c, 'NOT_FOUND') : apiError(c, 'VERSION_CONFLICT', current)
})

export default routes

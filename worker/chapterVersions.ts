import { Hono } from 'hono'
import {
  CHAPTER_HISTORY_LIMIT, type ChapterVersionDetail, type ChapterVersionList, type ChapterVersionSummary,
} from '../shared/contracts'
import { validateDocument } from '../shared/document'
import { apiError, requireSession, uuid, type ApiEnv } from './api'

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

export default routes

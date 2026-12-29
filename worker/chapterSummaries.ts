import { Hono } from 'hono'
import {
  parseSummaryOutput, parseSummaryRequest, parseSummarySave, SUMMARY_BODY_LIMIT,
  type SummaryProposal, type SummaryState,
} from '../shared/summaries'
import { DOCUMENT_SCHEMA_VERSION, validateDocument } from '../shared/document'
import { admitKnowledgeInference, chapterExcerpts, inferKnowledge } from './ai/knowledge'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const summaryPath = '/api/chapters/:chapterId/summary'

type SummaryRow = {
  chapterVersion: number
  summaryVersion: number | null
  summaryChapterVersion: number | null
  summaryText: string | null
}
type SourceRow = SummaryRow & { schemaVersion: number; contentJson: string }
type SavedRow = { chapterVersion: number; version: number; text: string }

const probeSql = `
  SELECT c.version AS chapterVersion, cs.version AS summaryVersion,
    cs.chapter_version AS summaryChapterVersion, cs.text AS summaryText
  FROM chapters c
  JOIN volumes v ON v.id = c.volume_id
  JOIN stories s ON s.id = v.story_id
  LEFT JOIN chapter_summaries cs ON cs.chapter_id = c.id
  WHERE c.id = ? AND s.user_id = ?
`

function toState(row: SummaryRow): SummaryState {
  const text = row.summaryText ?? ''
  return {
    version: row.summaryVersion ?? 0,
    text,
    source: String(row.chapterVersion),
    // A writer-saved summary is kept verbatim after its chapter moves on;
    // it is only reported stale, never rewritten or discarded.
    stale: text.length > 0 && row.summaryChapterVersion !== row.chapterVersion,
    included: 1,
    total: 1,
  }
}

function conflict(c: Parameters<typeof apiError>[0], row: SummaryRow) {
  return apiError(c, 'VERSION_CONFLICT', row.summaryVersion ?? 0)
}

routes.get(summaryPath, requireSession, async (c) => {
  const chapterId = c.req.param('chapterId')
  if (!uuid.test(chapterId)) return apiError(c, 'NOT_FOUND')
  const row = await c.env.DB.prepare(probeSql).bind(chapterId, c.var.userId).first<SummaryRow>()
  if (!row) return apiError(c, 'NOT_FOUND')
  return c.json(toState(row))
})

routes.put(summaryPath, ...mutation(SUMMARY_BODY_LIMIT), async (c) => {
  const chapterId = c.req.param('chapterId')
  if (!uuid.test(chapterId)) return apiError(c, 'NOT_FOUND')
  const save = parseSummarySave(readJsonObject(c))
  if (!save) return apiError(c, 'VALIDATION')
  const { DB } = c.env
  // One conditional upsert: the chapter must still be owned, be at the
  // requested source version, and the summary at the requested version.
  // The probe in the same batch classifies the outcome without a race.
  const [saved, probe] = await DB.batch<SavedRow | SummaryRow>([
    DB.prepare(`
      INSERT INTO chapter_summaries (chapter_id, chapter_version, version, text, updated_at)
      SELECT c.id, c.version, ?1, ?2, ?3
      FROM chapters c
      JOIN volumes v ON v.id = c.volume_id
      JOIN stories s ON s.id = v.story_id
      WHERE c.id = ?4 AND s.user_id = ?5 AND CAST(c.version AS TEXT) = ?6
        AND COALESCE((SELECT version FROM chapter_summaries WHERE chapter_id = c.id), 0) = ?7
      ON CONFLICT (chapter_id) DO UPDATE SET
        chapter_version = excluded.chapter_version,
        version = chapter_summaries.version + 1,
        text = excluded.text,
        updated_at = excluded.updated_at
      WHERE chapter_summaries.version = ?7
      RETURNING chapter_version AS chapterVersion, version, text
    `).bind(save.version + 1, save.text, Date.now(), chapterId, c.var.userId, save.source, save.version),
    DB.prepare(probeSql).bind(chapterId, c.var.userId),
  ])
  const row = saved.results[0] as SavedRow | undefined
  if (row) {
    return c.json({
      version: row.version, text: row.text, source: String(row.chapterVersion),
      stale: false, included: 1, total: 1,
    } satisfies SummaryState)
  }
  const current = probe.results[0] as SummaryRow | undefined
  if (!current) return apiError(c, 'NOT_FOUND')
  return conflict(c, current)
})

routes.post(summaryPath, ...mutation(SUMMARY_BODY_LIMIT), async (c) => {
  const chapterId = c.req.param('chapterId')
  if (!uuid.test(chapterId)) return apiError(c, 'NOT_FOUND')
  const request = parseSummaryRequest(readJsonObject(c))
  if (!request) return apiError(c, 'VALIDATION')
  const { DB } = c.env
  const source = await DB.prepare(`
    SELECT c.version AS chapterVersion, c.schema_version AS schemaVersion, c.content_json AS contentJson,
      cs.version AS summaryVersion, cs.chapter_version AS summaryChapterVersion, cs.text AS summaryText
    FROM chapters c
    JOIN volumes v ON v.id = c.volume_id
    JOIN stories s ON s.id = v.story_id
    LEFT JOIN chapter_summaries cs ON cs.chapter_id = c.id
    WHERE c.id = ? AND s.user_id = ?
  `).bind(chapterId, c.var.userId).first<SourceRow>()
  if (!source) return apiError(c, 'NOT_FOUND')
  const sourceToken = String(source.chapterVersion)
  const currentVersion = source.summaryVersion ?? 0
  if (request.version !== currentVersion || request.source !== sourceToken) {
    return apiError(c, 'VERSION_CONFLICT', currentVersion)
  }
  if (source.schemaVersion !== DOCUMENT_SCHEMA_VERSION) return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  let document: unknown
  try {
    document = JSON.parse(source.contentJson)
  } catch {
    return apiError(c, 'DEPENDENCY_UNAVAILABLE')
  }
  if (!validateDocument(document)) return apiError(c, 'DEPENDENCY_UNAVAILABLE')

  // Only the synced, saved prose is summarized, in bounded excerpts with
  // server-side aliases; no account or chapter ids leave this boundary.
  const built = chapterExcerpts(document)
  const proposal: SummaryProposal = {
    version: currentVersion, source: sourceToken, text: '', partial: built.partial,
    included: built.excerpts.length ? 1 : 0, total: 1,
  }
  if (!built.excerpts.length) {
    // An empty chapter needs no model call, but generation availability is
    // still gated: with inference unavailable this is 503, not a successful
    // empty proposal, and no daily quota is reserved either way.
    const deniedAdmission = await admitKnowledgeInference(c, c.var.userId)
    if (deniedAdmission) return deniedAdmission
    return c.json(proposal)
  }

  const outcome = await inferKnowledge(c, 'chapter', request.language, built.excerpts)
  if ('error' in outcome) return outcome.error
  const text = parseSummaryOutput(outcome.output)
  if (!text) return apiError(c, 'BAD_INFERENCE')

  // The chapter or summary may have moved on while inference ran. Recheck
  // ownership, source and summary version before handing back a draft;
  // stale drafts are discarded here and preserved only by the client.
  const current = await DB.prepare(probeSql).bind(chapterId, c.var.userId).first<SummaryRow>()
  if (!current) return apiError(c, 'NOT_FOUND')
  if (String(current.chapterVersion) !== sourceToken || (current.summaryVersion ?? 0) !== request.version) {
    return conflict(c, current)
  }
  return c.json({ ...proposal, text } satisfies SummaryProposal)
})

export default routes

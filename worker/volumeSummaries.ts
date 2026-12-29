import { Hono } from 'hono'
import {
  parseSummaryOutput, parseSummaryRequest, parseSummarySave, SUMMARY_BODY_LIMIT,
  type SummaryProposal, type SummaryState,
} from '../shared/summaries'
import { measureBytes } from '../shared/document'
import { admitKnowledgeInference, inferKnowledge } from './ai/knowledge'
import { apiError, mutation, readJsonObject, requireSession, uuid, type ApiEnv } from './api'

const routes = new Hono<ApiEnv>()
const summaryPath = '/api/volumes/:volumeId/summary'
// Same serialized budget the continuation context uses for its excerpts.
const excerptBudget = 19_200

type ChapterMeta = {
  id: string
  position: number
  chapterVersion: number
  summaryVersion: number | null
  summaryChapterVersion: number | null
  summaryLength: number
}
type StoredRow = { version: number | null; text: string | null; source: string | null }
type ProbeRow = StoredRow & { included: number; total: number }
type SavedRow = { version: number; text: string; source: string }
type VolumeContext = {
  fingerprint: string
  aggregates: FingerprintParts
  version: number
  text: string
  storedSource: string | null
  included: number
  total: number
}
type FingerprintParts = { count: number; chapterSum: number; summarySum: number; summaryChapterSum: number; hash: string }

const chapterMetaSql = `
  SELECT c.id, c.position, c.version AS chapterVersion,
    cs.version AS summaryVersion, cs.chapter_version AS summaryChapterVersion,
    COALESCE(length(cs.text), 0) AS summaryLength
  FROM chapters c
  LEFT JOIN chapter_summaries cs ON cs.chapter_id = c.id
  WHERE c.volume_id = ?
  ORDER BY c.position ASC, c.id ASC
`
const eligibleCountSql = `
  (SELECT count(*) FROM chapters c
   LEFT JOIN chapter_summaries cs ON cs.chapter_id = c.id
   WHERE c.volume_id = volumes.id AND cs.chapter_version = c.version AND length(cs.text) > 0)
`
const probeSql = `
  SELECT vs.version, vs.text, vs.source,
    ${eligibleCountSql} AS included,
    (SELECT count(*) FROM chapters WHERE volume_id = volumes.id) AS total
  FROM volumes
  JOIN stories s ON s.id = volumes.story_id
  LEFT JOIN volume_summaries vs ON vs.volume_id = volumes.id
  WHERE volumes.id = ? AND s.user_id = ?
`

function isEligible(row: ChapterMeta): boolean {
  return row.summaryLength > 0 && row.summaryChapterVersion === row.chapterVersion
}

function parseCount(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return
  const count = Number(value)
  if (Number.isSafeInteger(count) && count >= 0) return count
}

function parseFingerprint(token: string): FingerprintParts | undefined {
  const parts = token.split(':')
  if (parts.length !== 6 || parts[0] !== 'v1') return
  const count = parseCount(parts[1])
  const chapterSum = parseCount(parts[2])
  const summarySum = parseCount(parts[3])
  const summaryChapterSum = parseCount(parts[4])
  const hash = parts[5]
  if (count === undefined || chapterSum === undefined || summarySum === undefined
    || summaryChapterSum === undefined || !/^[0-9a-f]{64}$/.test(hash)) return
  return { count, chapterSum, summarySum, summaryChapterSum, hash }
}

// The source token is a compact SHA-256 fingerprint of the ordered chapter
// revisions and their saved summary revisions, prefixed with monotone
// aggregates. That keeps the token short for long volumes (no unbounded
// group concatenation) while the aggregates let the write-time SQL guard
// re-verify the snapshot without hashing in SQL.
async function fingerprint(volumeId: string, rows: ChapterMeta[]): Promise<{ token: string; parts: FingerprintParts }> {
  const canonical = rows.map((row) => [
    row.id, row.position, row.chapterVersion, row.summaryVersion ?? 0,
    row.summaryChapterVersion ?? 0, row.summaryLength,
  ].join(':')).join(';')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`v1|${volumeId}|${canonical}`))
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const parts: FingerprintParts = {
    count: rows.length,
    chapterSum: rows.reduce((sum, row) => sum + row.chapterVersion, 0),
    summarySum: rows.reduce((sum, row) => sum + (row.summaryVersion ?? 0), 0),
    summaryChapterSum: rows.reduce((sum, row) => sum + (row.summaryChapterVersion ?? 0), 0),
    hash,
  }
  return {
    token: `v1:${parts.count}:${parts.chapterSum}:${parts.summarySum}:${parts.summaryChapterSum}:${hash}`,
    parts,
  }
}

async function loadContext(db: D1Database, userId: string, volumeId: string): Promise<VolumeContext | null> {
  const owned = await db.prepare(`
    SELECT v.id FROM volumes v JOIN stories s ON s.id = v.story_id
    WHERE v.id = ? AND s.user_id = ?
  `).bind(volumeId, userId).first<{ id: string }>()
  if (!owned) return null
  const [storedResult, metaResult] = await Promise.all([
    db.prepare('SELECT version, text, source FROM volume_summaries WHERE volume_id = ?').bind(volumeId).first<StoredRow>(),
    db.prepare(chapterMetaSql).bind(volumeId).all<ChapterMeta>(),
  ])
  const rows = metaResult.results
  const { token, parts } = await fingerprint(volumeId, rows)
  return {
    fingerprint: token,
    aggregates: parts,
    version: storedResult?.version ?? 0,
    text: storedResult?.text ?? '',
    storedSource: storedResult?.source ?? null,
    included: rows.filter(isEligible).length,
    total: rows.length,
  }
}

function toState(context: VolumeContext): SummaryState {
  return {
    version: context.version,
    text: context.text,
    // Kept verbatim after its source moves on; only reported stale.
    stale: context.text.length > 0 && context.storedSource !== context.fingerprint,
    source: context.fingerprint,
    included: context.included,
    total: context.total,
  }
}

routes.get(summaryPath, requireSession, async (c) => {
  const volumeId = c.req.param('volumeId')
  if (!uuid.test(volumeId)) return apiError(c, 'NOT_FOUND')
  const context = await loadContext(c.env.DB, c.var.userId, volumeId)
  if (!context) return apiError(c, 'NOT_FOUND')
  return c.json<SummaryState>(toState(context))
})

routes.put(summaryPath, ...mutation(SUMMARY_BODY_LIMIT), async (c) => {
  const volumeId = c.req.param('volumeId')
  if (!uuid.test(volumeId)) return apiError(c, 'NOT_FOUND')
  const save = parseSummarySave(readJsonObject(c))
  if (!save) return apiError(c, 'VALIDATION')
  const { DB } = c.env
  const context = await loadContext(DB, c.var.userId, volumeId)
  if (!context) return apiError(c, 'NOT_FOUND')
  const parts = parseFingerprint(save.source)
  if (save.source !== context.fingerprint || !parts || save.version !== context.version) {
    return apiError(c, 'VERSION_CONFLICT', context.version)
  }
  // One conditional upsert. The aggregate subqueries re-verify, inside the
  // write itself, that no chapter or chapter summary moved after the
  // fingerprint was computed; the probe classifies failures in the same batch.
  const [saved, probe] = await DB.batch<SavedRow | ProbeRow>([
    DB.prepare(`
      INSERT INTO volume_summaries (volume_id, version, text, source, updated_at)
      SELECT v.id, ?1, ?2, ?3, ?4
      FROM volumes v JOIN stories s ON s.id = v.story_id
      WHERE v.id = ?5 AND s.user_id = ?6
        AND (SELECT count(*) FROM chapters WHERE volume_id = v.id) = ?7
        AND (SELECT COALESCE(SUM(version), 0) FROM chapters WHERE volume_id = v.id) = ?8
        AND (SELECT COALESCE(SUM(COALESCE(cs.version, 0)), 0) FROM chapters c2
          LEFT JOIN chapter_summaries cs ON cs.chapter_id = c2.id WHERE c2.volume_id = v.id) = ?9
        AND (SELECT COALESCE(SUM(COALESCE(cs.chapter_version, 0)), 0) FROM chapters c3
          LEFT JOIN chapter_summaries cs ON cs.chapter_id = c3.id WHERE c3.volume_id = v.id) = ?10
        AND COALESCE((SELECT version FROM volume_summaries WHERE volume_id = v.id), 0) = ?11
      ON CONFLICT (volume_id) DO UPDATE SET
        version = volume_summaries.version + 1,
        text = excluded.text,
        source = excluded.source,
        updated_at = excluded.updated_at
      WHERE volume_summaries.version = ?11
      RETURNING version, text, source
    `).bind(save.version + 1, save.text, save.source, Date.now(), volumeId, c.var.userId,
      parts.count, parts.chapterSum, parts.summarySum, parts.summaryChapterSum, save.version),
    DB.prepare(probeSql).bind(volumeId, c.var.userId),
  ])
  const row = saved.results[0] as SavedRow | undefined
  if (row) {
    const current = probe.results[0] as ProbeRow
    return c.json({
      version: row.version, text: row.text, source: row.source, stale: false,
      included: current?.included ?? context.included,
      total: current?.total ?? context.total,
    } satisfies SummaryState)
  }
  const current = probe.results[0] as ProbeRow | undefined
  if (!current) return apiError(c, 'NOT_FOUND')
  return apiError(c, 'VERSION_CONFLICT', current.version ?? 0)
})

routes.post(summaryPath, ...mutation(SUMMARY_BODY_LIMIT), async (c) => {
  const volumeId = c.req.param('volumeId')
  if (!uuid.test(volumeId)) return apiError(c, 'NOT_FOUND')
  const request = parseSummaryRequest(readJsonObject(c))
  if (!request) return apiError(c, 'VALIDATION')
  const { DB } = c.env
  const context = await loadContext(DB, c.var.userId, volumeId)
  if (!context) return apiError(c, 'NOT_FOUND')
  if (request.version !== context.version || request.source !== context.fingerprint) {
    return apiError(c, 'VERSION_CONFLICT', context.version)
  }

  // Only current, nonblank, version-matching writer-saved chapter summaries,
  // in (position, id) chapter order. No chapter prose and no deck
  // entries, notes, links or mentions are ever sent.
  const { results: eligible } = await DB.prepare(`
    SELECT cs.text AS text FROM chapters c
    JOIN chapter_summaries cs ON cs.chapter_id = c.id
    WHERE c.volume_id = ? AND cs.chapter_version = c.version AND length(cs.text) > 0
    ORDER BY c.position ASC, c.id ASC
  `).bind(volumeId).all<{ text: string }>()
  const excerpts: { id: string; text: string }[] = []
  for (const row of eligible) {
    const candidate = [...excerpts, { id: `p${excerpts.length + 1}`, text: row.text }]
    if (measureBytes(JSON.stringify(candidate)) > excerptBudget) break
    excerpts.push(candidate[candidate.length - 1])
  }
  const proposal: SummaryProposal = {
    version: context.version, source: context.fingerprint, text: '',
    partial: excerpts.length < context.total,
    included: excerpts.length, total: context.total,
  }
  if (!excerpts.length) {
    // No eligible summary needs no model call, but generation availability
    // is still gated exactly as in M22: with inference unavailable this is
    // 503, not a successful empty proposal, and no daily quota is reserved.
    const deniedAdmission = await admitKnowledgeInference(c, c.var.userId)
    if (deniedAdmission) return deniedAdmission
    return c.json(proposal)
  }

  const outcome = await inferKnowledge(c, 'volume', request.language, excerpts)
  if ('error' in outcome) return outcome.error
  const text = parseSummaryOutput(outcome.output)
  if (!text) return apiError(c, 'BAD_INFERENCE')

  // Recheck ownership, fingerprint and summary version after the await;
  // a generation based on a moved-on source is discarded, never persisted.
  const current = await loadContext(DB, c.var.userId, volumeId)
  if (!current) return apiError(c, 'NOT_FOUND')
  if (current.fingerprint !== request.source || current.version !== request.version) {
    return apiError(c, 'VERSION_CONFLICT', current.version)
  }
  return c.json({ ...proposal, text } satisfies SummaryProposal)
})

export default routes

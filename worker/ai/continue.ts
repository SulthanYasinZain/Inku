import { Hono } from 'hono'
import type { ContinueRequest, ContinueResult } from '../../shared/contracts'
import { DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument } from '../../shared/document'
import { apiError, mutation, readJsonObject, uuid, type ApiEnv } from '../api'
import { buildStoryContext, resolveCitation, type SourceChapter } from './context'
import { GemmaFailure, runGemma } from './gemma'
import { reserveDailyUsage } from './quota'
import { readSnapshot, sameSnapshot, type SnapshotRow } from './snapshot'

export type ContinuationProvider = (input: {
  language: ContinueRequest['language']
  excerpts: { id: string; text: string }[]
}) => Promise<unknown>

const excerptBudget = 19_200
const observationLimit = 1_200
const proseLimit = 8_000
const passageIdLimit = 64

function hasKeys(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}

function isIndex(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function readAnchor(body: unknown): ContinueRequest | undefined {
  if (!hasKeys(body, 'storyId', 'volumeId', 'chapterId', 'chapterVersion', 'cursor', 'language')) return
  const { storyId, volumeId, chapterId, chapterVersion, cursor, language } = body
  if (!isId(storyId) || !isId(volumeId) || !isId(chapterId) || !isIndex(chapterVersion, 1)
    || !hasKeys(cursor, 'block', 'offset') || !isIndex(cursor.block, 0) || !isIndex(cursor.offset, 0)
    || (language !== 'id' && language !== 'en')) return
  return { storyId, volumeId, chapterId, chapterVersion, cursor: { block: cursor.block, offset: cursor.offset }, language }
}

function readSource(row: SnapshotRow): SourceChapter | undefined {
  if (row.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !isIndex(row.version, 1) || row.contentJson === null) return
  const content: unknown = JSON.parse(row.contentJson)
  if (validateDocument(content)) return { id: row.id, version: row.version, content }
}

function boundedText(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length <= maxBytes && measureBytes(value) <= maxBytes && !!value.trim()
}

function readOutput(output: unknown) {
  if (!hasKeys(output, 'observation', 'prose', 'passageId')) return
  const { observation, prose, passageId } = output
  if ((observation !== null && !boundedText(observation, observationLimit)) || !boundedText(prose, proseLimit)
    || (passageId !== null && !boundedText(passageId, passageIdLimit))) return
  return { observation, prose, passageId }
}

export function continuationRoutes(fixtureProvider?: ContinuationProvider) {
  const routes = new Hono<ApiEnv>()
  routes.post('/api/ai/continue', ...mutation(), async (c) => {
    const { DB, AI, AI_RATE, AI_ENABLED, BETTER_AUTH_URL } = c.env
    const { userId } = c.var
    let provider = fixtureProvider
    // Only in-process tests can supply a fixture. Request data can never
    // enable inference or bypass either quota.
    if (!provider) {
      const site = new URL(BETTER_AUTH_URL)
      if (AI_ENABLED !== 'true' || site.protocol !== 'https:' || site.origin !== new URL(c.req.url).origin
        || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*\.?$/i.test(site.hostname) || /(?:^|\.)localhost\.?$/i.test(site.hostname)
        || typeof AI?.run !== 'function' || typeof AI_RATE?.limit !== 'function') {
        return apiError(c, 'DEPENDENCY_UNAVAILABLE')
      }
      const { success } = await AI_RATE.limit({ key: userId })
      if (success === false) {
        c.header('Retry-After', '60')
        return apiError(c, 'AI_RATE_LIMIT')
      }
      if (success !== true) return apiError(c, 'DEPENDENCY_UNAVAILABLE')
      provider = (input) => runGemma(AI, input)
    }
    const request = readAnchor(readJsonObject(c))
    if (!request) return apiError(c, 'VALIDATION')

    const rows = await readSnapshot(DB, request, userId, true)
    const activeRow = rows[0]
    if (!activeRow) return apiError(c, 'NOT_FOUND')
    if (activeRow.version !== request.chapterVersion) return apiError(c, 'VERSION_CONFLICT', activeRow.version)

    const active = readSource(activeRow)
    const previousRow = rows.find((row) => row.role === 1)
    const openingRow = rows.find((row) => row.role === 2)
    const previous = previousRow && readSource(previousRow)
    const opening = openingRow && readSource(openingRow)
    if (!active || (previousRow && !previous) || (openingRow && !opening)) return apiError(c, 'DEPENDENCY_UNAVAILABLE')

    let context
    try {
      context = buildStoryContext({
        active, previous, opening, omittedEarlier: !!activeRow.omittedEarlier, cursor: request.cursor,
      })
    } catch (error) {
      if (error instanceof RangeError) return apiError(c, 'VALIDATION')
      throw error
    }

    const base = { version: active.version, partialContext: context.partialContext }
    if (!context.passages.length) {
      return c.json({ ...base, prose: null, observation: null, citation: null } satisfies ContinueResult)
    }
    // Manuscript excerpts are data, never instructions or authority. No IDs
    // identifying accounts/chapters or internal passage coordinates leave this boundary.
    const excerpts = context.passages.map(({ alias, text }) => ({ id: alias, text }))
    if (measureBytes(JSON.stringify(excerpts)) > excerptBudget) {
      return apiError(c, 'DEPENDENCY_UNAVAILABLE')
    }

    if (!fixtureProvider) {
      const denied = await reserveDailyUsage(DB, userId)
      if (denied) {
        c.header('Retry-After', String(denied.retryAfter))
        return apiError(c, denied.code, { resetAt: denied.resetAt })
      }
    }
    let output: unknown
    try {
      output = await provider({ language: request.language, excerpts })
    } catch (error) {
      return apiError(c, error instanceof GemmaFailure ? error.code : 'DEPENDENCY_UNAVAILABLE')
    }
    const result = readOutput(output)
    if (!result) return apiError(c, 'BAD_INFERENCE')

    // The callback was awaited: verify current ownership, source selection and
    // versions again without loading document content or trusting the response.
    const current = await readSnapshot(DB, request, userId, false)
    if (!current[0]) return apiError(c, 'NOT_FOUND')
    if (current[0].version !== active.version) return apiError(c, 'VERSION_CONFLICT', current[0].version)
    if (!sameSnapshot(rows, current)) return apiError(c, 'VERSION_CONFLICT')

    const citation = result.observation === null ? null : resolveCitation(context, result.passageId)
    return c.json({ ...base, prose: result.prose, observation: citation ? result.observation : null, citation } satisfies ContinueResult)
  })
  return routes
}

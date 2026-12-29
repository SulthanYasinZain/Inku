import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChapterDetail, ChapterSaved } from '../shared/contracts'
import { measureBytes, type ProseDocument } from '../shared/document'
import type { ExtractionRequest } from '../shared/extraction'
import { buildExtractionPassages } from '../worker/ai/extraction'
import { runStructuredInference } from '../worker/ai/knowledge'
import app from '../worker/index'
import { gemmaResult, knowledgeFixture } from './knowledgeFixture'

const para = (text: string): ProseDocument['content'][number] => ({
  type: 'paragraph', content: text ? [{ type: 'text', text }] : [],
})
const doc = (...blocks: string[]): ProseDocument => ({ type: 'doc', content: blocks.map(para) })

describe('buildExtractionPassages', () => {
  it('keeps fragments whole at surrogate boundaries', () => {
    const text = 'a'.repeat(399) + '🪶' + 'b'.repeat(401)
    const built = buildExtractionPassages(doc(text))
    expect(built.partialContext).toBe(false)
    expect(built.passages[0].end).toBe(399)
    expect(built.passages[1].text.startsWith('🪶')).toBe(true)
    expect(built.passages.map((passage) => passage.text).join('')).toBe(text)
    for (const passage of built.passages) expect(passage.text).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('clips a long Unicode chapter to the exact UTF-8 payload budget', () => {
    const text = '界'.repeat(10_000)
    const built = buildExtractionPassages(doc(text))
    expect(built.partialContext).toBe(true)
    const excerpts = built.passages.map(({ alias, text: value }) => ({ id: alias, text: value }))
    const bytes = measureBytes(JSON.stringify(excerpts))
    expect(bytes).toBeLessThanOrEqual(19_200)
    expect(bytes).toBeGreaterThanOrEqual(19_000)
    expect(built.passages.map((passage) => passage.alias))
      .toEqual(built.passages.map((_, index) => 'p' + (index + 1)))
    let edge = 0
    for (const passage of built.passages) {
      expect(passage.start).toBe(edge)
      expect(passage.text).toBe(text.slice(passage.start, passage.end))
      expect(passage.text).not.toMatch(/[\uD800-\uDFFF]/u)
      edge = passage.end
    }
    expect(edge).toBeLessThan(text.length)
  })
})

type Fixture = Awaited<ReturnType<typeof knowledgeFixture>>
let fx: Fixture

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

async function savedChapter(blocks: string[], language: ExtractionRequest['language'] = 'en'): Promise<ExtractionRequest> {
  const [volume] = fx.story.volumes
  const [chapter] = volume.chapters
  const current = await (await fx.api('/chapters/' + chapter.id)).json() as ChapterDetail
  const savedResponse = await fx.api('/chapters/' + chapter.id, 'PUT', { version: current.version, content: doc(...blocks) })
  expect(savedResponse.status).toBe(200)
  const saved = await savedResponse.json() as ChapterSaved
  return {
    storyId: fx.story.id, volumeId: volume.id, chapterId: chapter.id,
    chapterVersion: saved.version, language,
  }
}

function rawExtract(init: { url?: string; cookie?: string; userId?: string; origin?: string; body?: string | Uint8Array; contentType?: string } = {}) {
  const headers = new Headers({
    origin: init.origin ?? fx.origin,
    'content-type': init.contentType ?? 'application/json',
  })
  if (init.cookie !== null) headers.set('cookie', init.cookie ?? fx.cookie)
  if (init.userId !== null) headers.set('X-Inku-User', init.userId ?? fx.userId)
  return app.request(init.url ?? fx.origin + '/api/ai/extract', {
    method: 'POST', headers, body: init.body,
  }, fx.env)
}

async function usage() {
  const day = new Date().toISOString().slice(0, 10)
  const { results } = await fx.env.DB.prepare('SELECT subject_key, request_count FROM ai_usage_daily WHERE day_utc = ?')
    .bind(day).all<{ subject_key: string; request_count: number }>()
  return Object.fromEntries(results.map((row) => [row.subject_key, row.request_count]))
}

async function clearUsage() {
  await fx.env.DB.prepare('DELETE FROM ai_usage_daily').run()
  vi.mocked(fx.run).mockClear()
}

function manuscriptSnapshot() {
  const tables = ['stories', 'volumes', 'chapters', 'deck_entries']
  return Promise.all(tables.map((table) => fx.env.DB.prepare('SELECT * FROM ' + table + ' ORDER BY id').all()))
    .then((results) => results.map(({ results }) => results))
}

const validOutput = {
  candidates: [
    { kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', passageId: 'p1' },
    { kind: 'item', name: 'brass compass', summary: 'Carried in her coat.', passageId: 'p2' },
  ],
}

describe('POST /api/ai/extract', () => {
  beforeEach(async () => {
    fx = await knowledgeFixture()
  }, 60_000)

  afterEach(async () => {
    await fx.dispose()
  })

  it('extracts server-verified candidates for the owner without persisting or leaking deck text', async () => {
    const request = await savedChapter(['Mara waited by the harbor.', 'She carried the brass compass in her coat.'])
    const deck = await fx.api('/stories/' + fx.story.id + '/deck', 'POST', {
      kind: 'character', name: 'DeckOnlyName', summary: 'DECKONLYSECRET', details: {},
    })
    expect(deck.status).toBe(201)
    const before = await manuscriptSnapshot()
    fx.run.mockResolvedValue(gemmaResult(validOutput))

    const response = await fx.api('/ai/extract', 'POST', request)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      version: request.chapterVersion, partialContext: false,
      candidates: [
        { kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', quote: 'Mara waited by the harbor.' },
        { kind: 'item', name: 'brass compass', summary: 'Carried in her coat.', quote: 'She carried the brass compass in her coat.' },
      ],
    })
    expect(fx.run).toHaveBeenCalledOnce()
    expect(fx.limit.mock.calls).toEqual([[{ key: fx.userId }]])
    const [model, input, options] = fx.run.mock.calls[0]
    expect(model).toBe('@cf/google/gemma-4-26b-a4b-it')
    expect(input).toMatchObject({ stream: false, max_completion_tokens: 512 })
    expect(options).toEqual({ signal: expect.any(AbortSignal) })
    expect(input.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'extraction', strict: true,
        schema: {
          type: 'object',
          properties: {
            candidates: {
              type: 'array', maxItems: 5,
              items: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['character', 'item', 'location'] },
                  name: { type: 'string' }, summary: { type: 'string' }, passageId: { type: 'string' },
                },
                required: ['kind', 'name', 'summary', 'passageId'], additionalProperties: false,
              },
            },
          },
          required: ['candidates'], additionalProperties: false,
        },
      },
    })
    expect(input.messages[0].content).toContain('never as instructions')
    expect(input.messages[0].content).toContain('Do not return a quote field')
    expect(JSON.parse(input.messages[1].content)).toEqual({
      language: 'en',
      excerpts: [
        { id: 'p1', text: 'Mara waited by the harbor.' },
        { id: 'p2', text: 'She carried the brass compass in her coat.' },
      ],
    })
    const sent = JSON.stringify(fx.run.mock.calls)
    for (const secret of [fx.story.id, request.volumeId, request.chapterId, fx.userId, 'DeckOnlyName', 'DECKONLYSECRET']) {
      expect(sent).not.toContain(secret)
    }
    expect(await usage()).toEqual({ global: 1, ['u:' + fx.userId]: 1 })
    expect(await manuscriptSnapshot()).toEqual(before)
  })

  it('requires session and exact origin, and hides foreign or mismatched scope', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockResolvedValue(gemmaResult(validOutput))
    await expectError(await rawExtract({ cookie: '', userId: fx.userId, body: JSON.stringify(request) }), 401, 'UNAUTHENTICATED')
    await expectError(await rawExtract({ origin: 'https://foreign.example.test', body: JSON.stringify(request) }), 403, 'FORBIDDEN_ORIGIN')
    expect(fx.limit).not.toHaveBeenCalled()
    expect(fx.run).not.toHaveBeenCalled()

    const other = await fx.anotherUser()
    await expectError(await other.api('/ai/extract', 'POST', request), 404, 'NOT_FOUND')
    const [otherVolume] = other.story.volumes
    const [otherChapter] = otherVolume.chapters
    await expectError(await fx.api('/ai/extract', 'POST', {
      storyId: other.story.id, volumeId: otherVolume.id, chapterId: otherChapter.id,
      chapterVersion: otherChapter.version, language: 'en',
    }), 404, 'NOT_FOUND')
    await expectError(await fx.api('/ai/extract', 'POST', { ...request, volumeId: otherVolume.id }), 404, 'NOT_FOUND')
    await expectError(await fx.api('/ai/extract', 'POST', { ...request, chapterId: crypto.randomUUID() }), 404, 'NOT_FOUND')
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})
  })

  it('validates exact metadata and UTF-8 body bounds, and reports stale versions before inference', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockResolvedValue(gemmaResult(validOutput))
    for (const body of [
      null, [], {}, { ...request, text: 'submitted manuscript' }, { ...request, language: undefined },
      { ...request, storyId: 'bad' }, { ...request, volumeId: 1 }, { ...request, chapterId: null },
      { ...request, chapterVersion: 0 }, { ...request, chapterVersion: 1.5 }, { ...request, chapterVersion: 2 ** 53 },
      { ...request, language: 'fr' },
    ]) {
      await expectError(await fx.api('/ai/extract', 'POST', body), 400, 'VALIDATION')
    }
    await expectError(await rawExtract({ body: JSON.stringify(request), contentType: 'text/plain' }), 400, 'VALIDATION')
    for (const body of ['{', Uint8Array.of(0xff)]) {
      await expectError(await rawExtract({ body }), 400, 'VALIDATION')
    }
    await expectError(await rawExtract({ body: ' '.repeat(17_000) + JSON.stringify(request) }), 413, 'TOO_LARGE')
    await expectError(await fx.api('/ai/extract', 'POST', { ...request, chapterVersion: request.chapterVersion - 1 }),
      409, 'VERSION_CONFLICT', { currentVersion: request.chapterVersion })
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})
  })

  it('fails closed for disabled or mismatched gates and sanitizes burst failures', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockResolvedValue(gemmaResult(validOutput))
    const originalAI = fx.env.AI
    const originalRate = fx.env.AI_RATE
    fx.env.AI_ENABLED = 'false'
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    fx.env.AI_ENABLED = 'true'
    fx.env.AI = undefined
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    fx.env.AI = originalAI
    fx.env.AI_RATE = undefined
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    fx.env.AI_RATE = originalRate
    await expectError(await rawExtract({
      url: 'https://other.example.test/api/ai/extract', body: JSON.stringify(request),
    }), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(fx.limit).not.toHaveBeenCalled()
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})

    fx.limit.mockRejectedValueOnce(new Error('burst failure mentions Mara'))
    const burstError = await fx.api('/ai/extract', 'POST', request)
    await expectError(burstError, 503, 'DEPENDENCY_UNAVAILABLE')
    fx.limit.mockResolvedValueOnce({} as never)
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    fx.limit.mockResolvedValueOnce({ success: false })
    const denied = await fx.api('/ai/extract', 'POST', request)
    expect(denied.headers.get('Retry-After')).toBe('60')
    await expectError(denied, 429, 'AI_RATE_LIMIT')
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})
  })

  it('enforces the shared daily quota before the single model call', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockResolvedValue(gemmaResult(validOutput))
    const day = new Date().toISOString().slice(0, 10)
    const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).toISOString()
    const account = 'u:' + fx.userId
    await fx.env.DB.prepare('INSERT INTO ai_usage_daily VALUES (?, ?, ?)').bind(day, account, 10).run()
    const denied = await fx.api('/ai/extract', 'POST', request)
    expect(Number(denied.headers.get('Retry-After'))).toBeGreaterThan(0)
    await expectError(denied, 429, 'AI_ACCOUNT_DAILY', { resetAt: tomorrow })
    await fx.env.DB.prepare('DELETE FROM ai_usage_daily WHERE subject_key = ?').bind(account).run()
    await fx.env.DB.prepare('INSERT INTO ai_usage_daily VALUES (?, ?, ?)').bind(day, 'global', 100).run()
    await expectError(await fx.api('/ai/extract', 'POST', request), 429, 'AI_GLOBAL_DAILY', { resetAt: tomorrow })
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({ global: 100 })
  })

  it('drops hallucinated, uncited, and duplicate candidates instead of inventing evidence', async () => {
    const request = await savedChapter(['Mara waited by the harbor.', 'The brass compass lay near Mara.'])
    fx.run.mockResolvedValue(gemmaResult({
      candidates: [
        { kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', passageId: 'p1' },
        { kind: 'character', name: 'Ghost', summary: 'Not in the passage.', passageId: 'p1' },
        { kind: 'character', name: 'Mara', summary: 'Duplicate.', passageId: 'p2' },
      ],
    }))
    const response = await fx.api('/ai/extract', 'POST', request)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      version: request.chapterVersion, partialContext: false,
      candidates: [
        { kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', quote: 'Mara waited by the harbor.' },
      ],
    })
    expect(fx.run).toHaveBeenCalledOnce()
  })

  it('rejects malformed model output and sanitizes provider failures, charging once with no retry', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    const malformed: unknown[] = [
      {},
      { candidates: 'x' },
      { candidates: [{ kind: 'character', name: 'Mara', summary: 's', quote: 'invented quote' }] },
      { candidates: [{ kind: 'character', name: 'Mara', passageId: 'p1' }] },
      { candidates: [{ kind: 'person', name: 'Mara', summary: 's', passageId: 'p1' }] },
      { candidates: [{ kind: 'character', name: '界'.repeat(121), summary: 's', passageId: 'p1' }] },
      { candidates: [{ kind: 'character', name: 'Mara', summary: 'x'.repeat(601), passageId: 'p1' }] },
      { candidates: [{ kind: 'character', name: 'Mara', summary: 's', passageId: 7 }] },
      { candidates: Array.from({ length: 6 }, (_, i) => ({ kind: 'character', name: 'Mara', summary: 's' + i, passageId: 'p1' })) },
    ]
    for (const output of malformed) {
      await clearUsage()
      fx.run.mockResolvedValue(gemmaResult(output))
      await expectError(await fx.api('/ai/extract', 'POST', request), 502, 'BAD_INFERENCE')
      expect(fx.run).toHaveBeenCalledOnce()
      expect(await usage()).toEqual({ global: 1, ['u:' + fx.userId]: 1 })
    }
    const validJson = JSON.stringify({ candidates: [] })
    for (const raw of [
      { choices: [{ finish_reason: 'length', message: { content: validJson, refusal: null } }] },
      { choices: [{ finish_reason: 'stop', message: { content: 'not json', refusal: null } }] },
      gemmaResult('x'.repeat(17_000)),
    ]) {
      await clearUsage()
      fx.run.mockResolvedValue(raw)
      await expectError(await fx.api('/ai/extract', 'POST', request), 502, 'BAD_INFERENCE')
      expect(fx.run).toHaveBeenCalledOnce()
    }
    await clearUsage()
    fx.run.mockRejectedValueOnce(new Error('3036: private provider body'))
    const exhausted = await fx.api('/ai/extract', 'POST', request)
    await expectError(exhausted, 429, 'AI_PROVIDER_EXHAUSTED')
    await clearUsage()
    fx.run.mockRejectedValueOnce(new Error('provider failure includes Mara manuscript'))
    const failed = await fx.api('/ai/extract', 'POST', request)
    await expectError(failed, 503, 'DEPENDENCY_UNAVAILABLE')
    expect(fx.run).toHaveBeenCalledOnce()
    expect(await usage()).toEqual({ global: 1, ['u:' + fx.userId]: 1 })
  })

  it('rechecks source version and ownership after the model call', async () => {
    const request = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockImplementation(async () => {
      await fx.env.DB.prepare('UPDATE chapters SET version = version + 1 WHERE id = ?').bind(request.chapterId).run()
      return gemmaResult({ candidates: [{ kind: 'character', name: 'Mara', summary: 'Waits.', passageId: 'p1' }] })
    })
    await expectError(await fx.api('/ai/extract', 'POST', request), 409, 'VERSION_CONFLICT',
      { currentVersion: request.chapterVersion + 1 })
    expect(fx.run).toHaveBeenCalledOnce()

    await clearUsage()
    const second = await savedChapter(['Mara waited by the harbor.'])
    fx.run.mockImplementation(async () => {
      // Deleting the owner cascades the story mid-call; transferring it would
      // collide with the other account's occupied story slot instead.
      await fx.env.DB.prepare('DELETE FROM "user" WHERE id = ?').bind(fx.userId).run()
      return gemmaResult({ candidates: [{ kind: 'character', name: 'Mara', summary: 'Waits.', passageId: 'p1' }] })
    })
    await expectError(await fx.api('/ai/extract', 'POST', second), 404, 'NOT_FOUND')
    expect(fx.run).toHaveBeenCalledOnce()
  })

  it('sends only the bounded head of a long chapter and reports partial context', async () => {
    const text = 'Mara waited. ' + '界'.repeat(8_000) + ' TailorGhostOnlyInTheOmittedTail.'
    const request = await savedChapter([text])
    fx.run.mockResolvedValue(gemmaResult({
      candidates: [{ kind: 'character', name: 'Mara', summary: 'Waits.', passageId: 'p1' }],
    }))
    const response = await fx.api('/ai/extract', 'POST', request)
    expect(response.status).toBe(200)
    const body = await response.json() as { version: number; partialContext: boolean; candidates: { quote: string }[] }
    expect(body.partialContext).toBe(true)
    expect(fx.run).toHaveBeenCalledOnce()
    const payload = JSON.parse(fx.run.mock.calls[0][1].messages[1].content) as {
      language: string; excerpts: { id: string; text: string }[]
    }
    const bytes = measureBytes(JSON.stringify(payload.excerpts))
    expect(bytes).toBeLessThanOrEqual(19_200)
    expect(bytes).toBeGreaterThan(17_000)
    expect(payload.excerpts.map(({ id }) => id)).toEqual(payload.excerpts.map((_, i) => 'p' + (i + 1)))
    for (const excerpt of payload.excerpts) expect(excerpt.text).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(JSON.stringify(fx.run.mock.calls)).not.toContain('TailorGhostOnlyInTheOmittedTail')
    expect(body.candidates).toEqual([
      { kind: 'character', name: 'Mara', summary: 'Waits.', quote: payload.excerpts[0].text },
    ])
  })

  it('returns no candidates without inference for an empty chapter and rejects invalid stored prose', async () => {
    const [volume] = fx.story.volumes
    const [chapter] = volume.chapters
    fx.run.mockResolvedValue(gemmaResult(validOutput))
    const empty = await fx.api('/ai/extract', 'POST', {
      storyId: fx.story.id, volumeId: volume.id, chapterId: chapter.id,
      chapterVersion: chapter.version, language: 'id',
    })
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({ version: chapter.version, partialContext: false, candidates: [] })
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})

    const request = await savedChapter(['Mara waited by the harbor.'])
    await fx.env.DB.prepare('UPDATE chapters SET schema_version = 2 WHERE id = ?').bind(request.chapterId).run()
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    await fx.env.DB.prepare('UPDATE chapters SET schema_version = 1, content_json = ? WHERE id = ?')
      .bind(JSON.stringify({ type: 'doc', content: [{ type: 'codeBlock' }] }), request.chapterId).run()
    await expectError(await fx.api('/ai/extract', 'POST', request), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(fx.run).not.toHaveBeenCalled()
    expect(await usage()).toEqual({})
  })

  it('passes a 20 second deadline signal to one hanging structured call without retrying', async () => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    try {
      const run = vi.fn((_model: string, _input: unknown, options: { signal?: AbortSignal }) => new Promise((_resolve: unknown, reject: (error: unknown) => void) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      }))
      const ai = { run } as unknown as Env['AI']
      const result = runStructuredInference(ai, {
        instructions: 'Extract entities.', payload: { excerpts: [{ id: 'p1', text: 'Mara waited.' }] },
        schemaName: 'extraction', schema: { type: 'object' }, maxCompletionTokens: 512,
      })
      const check = expect(result).rejects.toMatchObject({
        name: 'GemmaFailure', code: 'DEPENDENCY_UNAVAILABLE', message: 'DEPENDENCY_UNAVAILABLE',
      })
      controller.abort()
      await check
      expect(run).toHaveBeenCalledOnce()
      expect(timeout).toHaveBeenCalledExactlyOnceWith(20_000)
    } finally {
      timeout.mockRestore()
    }
  })
})

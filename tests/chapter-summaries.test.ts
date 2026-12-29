import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChapterSaved } from '../shared/contracts'
import type { ProseDocument } from '../shared/document'
import {
  parseSummaryOutput, parseSummaryRequest, parseSummarySave, SUMMARY_LIMIT,
  type SummaryProposal, type SummaryState,
} from '../shared/summaries'
import app from '../worker/index'
import { gemmaResult, knowledgeFixture } from './knowledgeFixture'

type Fixture = Awaited<ReturnType<typeof knowledgeFixture>>
let fx: Fixture

const doc = (text: string): ProseDocument => ({
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const astral = String.fromCodePoint(0x1f680)

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

async function readJson<T>(response: Response) {
  return await response.json() as T
}

async function chapterFixture(prose = 'Mara waited by the harbor as the tide came in.') {
  const account = await fx.anotherUser()
  const [volume] = account.story.volumes
  const [chapter] = volume.chapters
  const saved = await account.api(`/api/chapters/${chapter.id}`, 'PUT', { version: chapter.version, content: doc(prose) })
  expect(saved.status).toBe(200)
  const { version } = await readJson<ChapterSaved>(saved)
  return { ...account, volume, chapter, chapterVersion: version, path: `/api/chapters/${chapter.id}/summary` }
}

async function getState(f: Awaited<ReturnType<typeof chapterFixture>>) {
  const response = await f.api(f.path)
  expect(response.status).toBe(200)
  return readJson<SummaryState>(response)
}

beforeAll(async () => {
  fx = await knowledgeFixture({ migrations: ['0006_chapter_summaries.sql'] })
}, 60_000)

afterAll(async () => {
  await fx.dispose()
})

beforeEach(() => {
  vi.mocked(fx.run).mockReset()
})

describe('summary contracts', () => {
  it('publishes the 1500 code point limit and strict save/request/output parsers', () => {
    expect(SUMMARY_LIMIT).toBe(1500)
    expect(parseSummarySave({ version: 0, source: '2', text: '  kept  ' })).toEqual({ version: 0, source: '2', text: 'kept' })
    expect(parseSummarySave({ version: 0, source: '1', text: '' })).toEqual({ version: 0, source: '1', text: '' })
    const atLimit = astral.repeat(SUMMARY_LIMIT)
    expect(parseSummarySave({ version: 3, source: 'v1:3:9:1:2:' + 'a'.repeat(64), text: atLimit })?.text).toBe(atLimit)
    for (const value of [
      null, [], {}, { version: 0, source: '1' }, { version: 0, source: '1', text: 'x', extra: 1 },
      { version: -1, source: '1', text: 'x' }, { version: 0.5, source: '1', text: 'x' },
      { version: '0', source: '1', text: 'x' }, { version: Number.MAX_SAFE_INTEGER + 1, source: '1', text: 'x' },
      { version: 0, source: '', text: 'x' }, { version: 0, source: 'has space', text: 'x' },
      { version: 0, source: 'a'.repeat(257), text: 'x' }, { version: 0, source: 1, text: 'x' },
      { version: 0, source: '1', text: null }, { version: 0, source: '1', text: astral.repeat(SUMMARY_LIMIT + 1) },
      { version: 0, source: '1', text: 'bad\u0000text' }, { version: 0, source: '1', text: 'lone\ud800surrogate' },
    ]) expect(parseSummarySave(value)).toBeUndefined()

    expect(parseSummaryRequest({ version: 0, source: '2', language: 'id' }))
      .toEqual({ version: 0, source: '2', language: 'id' })
    for (const value of [
      null, {}, { version: 0, source: '2' }, { version: 0, source: '2', language: 'fr' },
      { version: 0, source: '2', language: 'EN' }, { version: -1, source: '2', language: 'en' },
      { version: 0, source: '2', language: 'en', text: 'projected' },
    ]) expect(parseSummaryRequest(value)).toBeUndefined()

    expect(parseSummaryOutput({ summary: '  A draft  ' })).toBe('A draft')
    for (const value of [
      null, 'draft', {}, { summary: '' }, { summary: '   ' }, { summary: 3 },
      { summary: 'x', prose: 'y' }, { text: 'x' }, { summary: astral.repeat(SUMMARY_LIMIT + 1) },
    ]) expect(parseSummaryOutput(value)).toBeUndefined()
  })

  it('rejects prototypes, accessors and hidden fields without invoking getters', () => {
    const getter = vi.fn(() => 'unexpected')
    const withGetter = { version: 0, source: '1' }
    Object.defineProperty(withGetter, 'text', { get: getter, enumerable: true })
    for (const value of [
      Object.create({ version: 0, source: '1', text: 'x' }),
      withGetter,
      Object.defineProperty({}, 'version', { value: 0, enumerable: false }),
      JSON.parse('{"version":0,"source":"1","text":"x","__proto__":{}}'),
    ]) expect(parseSummarySave(value)).toBeUndefined()
    expect(getter).not.toHaveBeenCalled()
  })
})

describe('chapter summaries', { timeout: 30_000 }, () => {
  it('defaults to empty version 0 sourced at the current chapter version', async () => {
    const f = await chapterFixture()
    expect(await getState(f)).toEqual({
      version: 0, text: '', source: String(f.chapterVersion), stale: false, included: 1, total: 1,
    })
  })

  it('saves manually, increments monotonically, keeps text stale after chapter edits, and clears explicitly', async () => {
    const f = await chapterFixture()
    const saved = await f.api(f.path, 'PUT', { version: 0, source: String(f.chapterVersion), text: '  Mara waits for the tide.  ' })
    expect(saved.status).toBe(200)
    expect(await readJson<SummaryState>(saved)).toEqual({
      version: 1, text: 'Mara waits for the tide.', source: String(f.chapterVersion),
      stale: false, included: 1, total: 1,
    })

    // A stale source or version can never overwrite the writer's saved text.
    await expectError(await f.api(f.path, 'PUT', { version: 0, source: String(f.chapterVersion), text: 'Overwrite' }),
      409, 'VERSION_CONFLICT', { currentVersion: 1 })
    await expectError(await f.api(f.path, 'PUT', { version: 1, source: '999', text: 'Overwrite' }),
      409, 'VERSION_CONFLICT', { currentVersion: 1 })
    expect((await getState(f)).text).toBe('Mara waits for the tide.')

    const edited = await f.api(`/api/chapters/${f.chapter.id}`, 'PUT', {
      version: f.chapterVersion, content: doc('Mara left before the tide came in.'),
    })
    expect(edited.status).toBe(200)
    const { version: movedVersion } = await readJson<ChapterSaved>(edited)
    expect(await getState(f)).toEqual({
      version: 1, text: 'Mara waits for the tide.', source: String(movedVersion),
      stale: true, included: 1, total: 1,
    })

    // Saving against the fresh source succeeds and clears the stale flag.
    const resaved = await f.api(f.path, 'PUT', { version: 1, source: String(movedVersion), text: 'Mara left early.' })
    expect(resaved.status).toBe(200)
    expect(await readJson<SummaryState>(resaved)).toMatchObject({ version: 2, text: 'Mara left early.', stale: false })

    // Explicit clearing is a tombstone save: version still increments.
    const cleared = await f.api(f.path, 'PUT', { version: 2, source: String(movedVersion), text: '   ' })
    expect(cleared.status).toBe(200)
    expect(await readJson<SummaryState>(cleared)).toEqual({
      version: 3, text: '', source: String(movedVersion), stale: false, included: 1, total: 1,
    })
  })

  it('allows only one of two concurrent saves at the same version', async () => {
    const f = await chapterFixture()
    const body = (text: string) => ({ version: 0, source: String(f.chapterVersion), text })
    const responses = await Promise.all([f.api(f.path, 'PUT', body('First')), f.api(f.path, 'PUT', body('Second'))])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    const state = await getState(f)
    expect(state.version).toBe(1)
    expect(['First', 'Second']).toContain(state.text)
  })

  it('rejects invalid bodies and hides foreign or missing chapters', async () => {
    const f = await chapterFixture()
    const foreign = await fx.anotherUser()
    for (const body of [
      null, {}, { version: 0, source: String(f.chapterVersion) },
      { version: 0, source: String(f.chapterVersion), text: 'x', language: 'en' },
      { version: -1, source: String(f.chapterVersion), text: 'x' },
      { version: 0, source: String(f.chapterVersion), text: astral.repeat(SUMMARY_LIMIT + 1) },
    ]) await expectError(await f.api(f.path, 'PUT', body), 400, 'VALIDATION')

    for (const method of ['GET', 'PUT', 'POST'] as const) {
      const body = method === 'GET' ? undefined
        : method === 'PUT' ? { version: 0, source: String(f.chapterVersion), text: 'Foreign' }
        : { version: 0, source: String(f.chapterVersion), language: 'en' as const }
      await expectError(await foreign.api(f.path, method, body), 404, 'NOT_FOUND')
    }
    expect(fx.run).not.toHaveBeenCalled()
    for (const path of ['/api/chapters/not-a-uuid/summary', `/api/chapters/${crypto.randomUUID()}/summary`]) {
      await expectError(await f.api(path), 404, 'NOT_FOUND')
      await expectError(await f.api(path, 'PUT', { version: 0, source: '1', text: 'x' }), 404, 'NOT_FOUND')
    }
  })

  it('requires a session and the mutation origin', async () => {
    const f = await chapterFixture()
    const url = `${fx.origin}/api/chapters/${f.chapter.id}/summary`
    await expectError(await app.request(url, { headers: { origin: fx.origin } }, fx.env), 401, 'UNAUTHENTICATED')
    await expectError(await app.request(url, {
      method: 'PUT',
      headers: { origin: 'https://foreign.example.test', cookie: f.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 0, source: String(f.chapterVersion), text: 'x' }),
    }, fx.env), 403, 'FORBIDDEN_ORIGIN')
  })

  it('generates a proposal only: no persistence, no manuscript change, saved prose only', async () => {
    const f = await chapterFixture('Mara charted the harbor lights before dawn.')
    const before = await (await f.api(`/api/chapters/${f.chapter.id}`)).json()
    vi.mocked(fx.run).mockResolvedValue(gemmaResult({ summary: '  Mara charts the harbor before dawn.  ' }))
    const response = await f.api(f.path, 'POST', { version: 0, source: String(f.chapterVersion), language: 'en' })
    expect(response.status).toBe(200)
    expect(await readJson<SummaryProposal>(response)).toEqual({
      version: 0, source: String(f.chapterVersion), text: 'Mara charts the harbor before dawn.',
      partial: false, included: 1, total: 1,
    })
    expect(fx.run).toHaveBeenCalledOnce()
    const payload = JSON.stringify(vi.mocked(fx.run).mock.calls)
    expect(payload).toContain('Mara charted the harbor lights before dawn.')
    expect(payload).not.toContain(f.chapter.id)
    expect(payload).not.toContain(f.userId)
    expect(await getState(f)).toMatchObject({ version: 0, text: '' })
    expect(await (await f.api(`/api/chapters/${f.chapter.id}`)).json()).toEqual(before)
  })

  it('returns an empty proposal without inference for an empty saved chapter', async () => {
    const f = await chapterFixture()
    const created = await f.api(`/api/volumes/${f.volume.id}/chapters`, 'POST', {})
    expect(created.status).toBe(201)
    const { chapter } = await readJson<{ chapter: { id: string; version: number } }>(created)
    const path = `/api/chapters/${chapter.id}/summary`
    const response = await f.api(path, 'POST', { version: 0, source: String(chapter.version), language: 'id' })
    expect(response.status).toBe(200)
    expect(await readJson<SummaryProposal>(response)).toEqual({
      version: 0, source: String(chapter.version), text: '', partial: false, included: 0, total: 1,
    })
    expect(fx.run).not.toHaveBeenCalled()
  })

  it('refuses stale generation requests without calling inference', async () => {
    const f = await chapterFixture()
    for (const body of [
      { version: 1, source: String(f.chapterVersion), language: 'en' },
      { version: 0, source: '999', language: 'en' },
      { version: 0, source: String(f.chapterVersion), language: 'fr' },
      { version: 0, source: String(f.chapterVersion), language: 'en', text: 'projected' },
    ]) {
      const expected = (body as { language: string }).language === 'fr' || 'text' in body ? 400 : 409
      const response = await f.api(f.path, 'POST', body)
      if (expected === 409) await expectError(response, 409, 'VERSION_CONFLICT', { currentVersion: 0 })
      else await expectError(response, 400, 'VALIDATION')
    }
    expect(fx.run).not.toHaveBeenCalled()
  })

  it('rejects malformed model output as BAD_INFERENCE and persists nothing', async () => {
    const f = await chapterFixture()
    for (const output of [{ summary: 42 }, { text: 'wrong field' }, { summary: 'x', extra: true }, 'not json']) {
      vi.mocked(fx.run).mockResolvedValue(gemmaResult(output))
      await expectError(
        await f.api(f.path, 'POST', { version: 0, source: String(f.chapterVersion), language: 'en' }),
        502, 'BAD_INFERENCE',
      )
    }
    expect(await getState(f)).toMatchObject({ version: 0, text: '' })
  })

  it('discards a draft whose source moves during inference', async () => {
    const f = await chapterFixture()
    vi.mocked(fx.run).mockImplementation(async () => {
      await fx.env.DB.prepare('UPDATE chapters SET version = version + 1, content_json = ? WHERE id = ?')
        .bind(JSON.stringify(doc('Changed while the model was thinking.')), f.chapter.id).run()
      return gemmaResult({ summary: 'Late draft' })
    })
    await expectError(
      await f.api(f.path, 'POST', { version: 0, source: String(f.chapterVersion), language: 'en' }),
      409, 'VERSION_CONFLICT', { currentVersion: 0 },
    )
    expect(await getState(f)).toMatchObject({ version: 0, text: '', stale: false })
  })

  it('cascades the summary row when its chapter is deleted', async () => {
    const f = await chapterFixture()
    const saved = await f.api(f.path, 'PUT', { version: 0, source: String(f.chapterVersion), text: 'To be cascaded' })
    expect(saved.status).toBe(200)
    await fx.env.DB.prepare('DELETE FROM chapters WHERE id = ?').bind(f.chapter.id).run()
    expect(await fx.env.DB.prepare('SELECT count(*) AS total FROM chapter_summaries WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('total')).toBe(0)
    await expectError(await f.api(f.path), 404, 'NOT_FOUND')
  })
})

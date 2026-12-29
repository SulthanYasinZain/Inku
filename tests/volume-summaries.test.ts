import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChapterMetadata, ChapterSaved } from '../shared/contracts'
import { measureBytes, type ProseDocument } from '../shared/document'
import type { SummaryProposal, SummaryState } from '../shared/summaries'
import app from '../worker/index'
import { gemmaResult, knowledgeFixture } from './knowledgeFixture'

type Fixture = Awaited<ReturnType<typeof knowledgeFixture>>
let fx: Fixture

const doc = (text: string): ProseDocument => ({
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

async function readJson<T>(response: Response) {
  return await response.json() as T
}

type Account = Awaited<ReturnType<Fixture['anotherUser']>>

async function addChapter(account: Account, volumeId: string, prose: string) {
  const created = await account.api(`/api/volumes/${volumeId}/chapters`, 'POST', {})
  expect(created.status).toBe(201)
  const { chapter } = await readJson<{ chapter: ChapterMetadata }>(created)
  const saved = await account.api(`/api/chapters/${chapter.id}`, 'PUT', { version: chapter.version, content: doc(prose) })
  expect(saved.status).toBe(200)
  const { version } = await readJson<ChapterSaved>(saved)
  return { ...chapter, version }
}

async function saveChapterSummary(account: Account, chapter: { id: string; version: number }, text: string, version = 0) {
  const response = await account.api(`/api/chapters/${chapter.id}/summary`, 'PUT', {
    version, source: String(chapter.version), text,
  })
  expect(response.status).toBe(200)
  return readJson<SummaryState>(response)
}

async function volumeFixture() {
  const account = await fx.anotherUser()
  const [volume] = account.story.volumes
  const [first] = volume.chapters
  const savedFirst = await account.api(`/api/chapters/${first.id}`, 'PUT', {
    version: first.version, content: doc('PROSESECRET one: Mara reaches the harbor.'),
  })
  expect(savedFirst.status).toBe(200)
  const firstCurrent = { ...first, version: (await readJson<ChapterSaved>(savedFirst)).version }
  const second = await addChapter(account, volume.id, 'PROSESECRET two: the tide turns.')
  const third = await addChapter(account, volume.id, 'PROSESECRET three: dawn departure.')
  return { account, volume, chapters: [firstCurrent, second, third], path: `/api/volumes/${volume.id}/summary` }
}

async function getState(f: Awaited<ReturnType<typeof volumeFixture>>) {
  const response = await f.account.api(f.path)
  expect(response.status).toBe(200)
  return readJson<SummaryState>(response)
}

beforeAll(async () => {
  fx = await knowledgeFixture({ migrations: ['0006_chapter_summaries.sql', '0007_volume_summaries.sql'] })
}, 60_000)

afterAll(async () => {
  await fx.dispose()
})

beforeEach(() => {
  vi.mocked(fx.run).mockReset()
})

describe('volume summaries', { timeout: 30_000 }, () => {
  it('defaults to version 0 with a compact fingerprint over ordered chapters', async () => {
    const f = await volumeFixture()
    const state = await getState(f)
    expect(state).toMatchObject({ version: 0, text: '', stale: false, included: 0, total: 3 })
    expect(state.source).toMatch(/^v1:3:\d+:\d+:\d+:[0-9a-f]{64}$/)
    expect(state.source.length).toBeLessThanOrEqual(256)
    expect((await getState(f)).source).toBe(state.source)
  })

  it('generates a proposal from saved chapter summaries only, in order, without prose or deck notes', async () => {
    const f = await volumeFixture()
    await saveChapterSummary(f.account, f.chapters[0], 'SUMMARYONE Mara reaches the harbor.')
    await saveChapterSummary(f.account, f.chapters[1], 'SUMMARYTWO the tide turns.')
    const deck = await f.account.api(`/api/stories/${f.account.story.id}/deck`, 'POST', {
      kind: 'character', name: 'Mara', summary: 'DECKNOTESECRET', details: {},
    })
    expect(deck.status).toBe(201)

    const state = await getState(f)
    expect(state).toMatchObject({ included: 2, total: 3 })
    vi.mocked(fx.run).mockResolvedValue(gemmaResult({ summary: '  The volume follows Mara to the harbor.  ' }))
    const response = await f.account.api(f.path, 'POST', { version: state.version, source: state.source, language: 'en' })
    expect(response.status).toBe(200)
    expect(await readJson<SummaryProposal>(response)).toEqual({
      version: 0, source: state.source, text: 'The volume follows Mara to the harbor.',
      partial: true, included: 2, total: 3,
    })
    expect(fx.run).toHaveBeenCalledOnce()
    const payload = JSON.stringify(vi.mocked(fx.run).mock.calls)
    expect(payload.indexOf('SUMMARYONE')).toBeGreaterThanOrEqual(0)
    expect(payload.indexOf('SUMMARYONE')).toBeLessThan(payload.indexOf('SUMMARYTWO'))
    expect(payload).not.toContain('PROSESECRET')
    expect(payload).not.toContain('DECKNOTESECRET')
    expect(payload).not.toContain(f.volume.id)
    // Proposal only: nothing was persisted.
    expect(await getState(f)).toMatchObject({ version: 0, text: '' })
  })

  it('saves manually, reports stale without losing writer text, and clears explicitly', async () => {
    const f = await volumeFixture()
    await saveChapterSummary(f.account, f.chapters[0], 'Chapter one summary.')
    const state = await getState(f)
    const saved = await f.account.api(f.path, 'PUT', { version: 0, source: state.source, text: '  A volume about Mara.  ' })
    expect(saved.status).toBe(200)
    expect(await readJson<SummaryState>(saved)).toEqual({
      version: 1, text: 'A volume about Mara.', source: state.source, stale: false, included: 1, total: 3,
    })

    await expectError(await f.account.api(f.path, 'PUT', { version: 0, source: state.source, text: 'Overwrite' }),
      409, 'VERSION_CONFLICT', { currentVersion: 1 })

    // Editing a chapter makes its saved summary ineligible and the volume stale.
    const edited = await f.account.api(`/api/chapters/${f.chapters[0].id}`, 'PUT', {
      version: f.chapters[0].version, content: doc('PROSESECRET revised opening.'),
    })
    expect(edited.status).toBe(200)
    const stale = await getState(f)
    expect(stale).toMatchObject({ version: 1, text: 'A volume about Mara.', stale: true, included: 0, total: 3 })
    expect(stale.source).not.toBe(state.source)
    await expectError(await f.account.api(f.path, 'PUT', { version: 1, source: state.source, text: 'Overwrite' }),
      409, 'VERSION_CONFLICT', { currentVersion: 1 })
    expect((await getState(f)).text).toBe('A volume about Mara.')

    const resaved = await f.account.api(f.path, 'PUT', { version: 1, source: stale.source, text: 'A revised volume.' })
    expect(resaved.status).toBe(200)
    expect(await readJson<SummaryState>(resaved)).toMatchObject({ version: 2, text: 'A revised volume.', stale: false })

    const current = await getState(f)
    const cleared = await f.account.api(f.path, 'PUT', { version: 2, source: current.source, text: '' })
    expect(cleared.status).toBe(200)
    expect(await readJson<SummaryState>(cleared)).toMatchObject({ version: 3, text: '', stale: false })
  })

  it('returns an empty proposal without inference when no chapter summary is eligible', async () => {
    const f = await volumeFixture()
    const state = await getState(f)
    const response = await f.account.api(f.path, 'POST', { version: 0, source: state.source, language: 'id' })
    expect(response.status).toBe(200)
    expect(await readJson<SummaryProposal>(response)).toEqual({
      version: 0, source: state.source, text: '', partial: true, included: 0, total: 3,
    })
    expect(fx.run).not.toHaveBeenCalled()
  })

  it('handles an empty volume with total 0 and no inference', async () => {
    const account = await fx.anotherUser()
    const created = await account.api(`/api/stories/${account.story.id}/volumes`, 'POST', {})
    expect(created.status).toBe(201)
    const { volume } = await readJson<{ volume: { id: string } }>(created)
    const path = `/api/volumes/${volume.id}/summary`
    const state = await readJson<SummaryState>(await account.api(path))
    expect(state).toMatchObject({ version: 0, text: '', stale: false, included: 0, total: 0 })
    const proposal = await readJson<SummaryProposal>(await account.api(path, 'POST', {
      version: 0, source: state.source, language: 'en',
    }))
    expect(proposal).toEqual({ version: 0, source: state.source, text: '', partial: false, included: 0, total: 0 })
    expect(fx.run).not.toHaveBeenCalled()
  })

  it('caps the serialized excerpt budget for a long volume and reports partial', async () => {
    const account = await fx.anotherUser()
    const [volume] = account.story.volumes
    const chapters = [
      ...(await (async () => {
        const [first] = volume.chapters
        const saved = await account.api(`/api/chapters/${first.id}`, 'PUT', { version: first.version, content: doc('opening') })
        expect(saved.status).toBe(200)
        return [{ ...first, version: (await readJson<ChapterSaved>(saved)).version }]
      })()),
    ]
    for (let index = chapters.length; index < 15; index++) {
      chapters.push(await addChapter(account, volume.id, `prose ${index}`))
    }
    for (const [index, chapter] of chapters.entries()) {
      await saveChapterSummary(account, chapter, `MARK${index}` + 'a'.repeat(1400))
    }
    const path = `/api/volumes/${volume.id}/summary`
    const state = await readJson<SummaryState>(await account.api(path))
    expect(state).toMatchObject({ included: 15, total: 15 })
    expect(state.source.length).toBeLessThanOrEqual(256)
    vi.mocked(fx.run).mockResolvedValue(gemmaResult({ summary: 'Long volume draft' }))
    const response = await account.api(path, 'POST', { version: 0, source: state.source, language: 'en' })
    expect(response.status).toBe(200)
    const proposal = await readJson<SummaryProposal>(response)
    expect(proposal.text).toBe('Long volume draft')
    expect(proposal.partial).toBe(true)
    expect(proposal.included).toBeGreaterThan(0)
    expect(proposal.included).toBeLessThan(15)
    expect(proposal.total).toBe(15)
    const [, optionsArg] = vi.mocked(fx.run).mock.calls[0] as unknown[]
    const content = (optionsArg as { messages: { content: string }[] }).messages[1].content
    const payload = JSON.parse(content) as { excerpts: { id: string; text: string }[] }
    expect(measureBytes(JSON.stringify(payload.excerpts))).toBeLessThanOrEqual(19_200)
    expect(payload.excerpts).toHaveLength(proposal.included)
    expect(payload.excerpts.every((excerpt, index) => excerpt.id === `p${index + 1}`)).toBe(true)
  })

  it('refuses stale requests and malformed output without persisting', async () => {
    const f = await volumeFixture()
    await saveChapterSummary(f.account, f.chapters[0], 'Eligible summary.')
    const state = await getState(f)
    await expectError(await f.account.api(f.path, 'POST', { version: 9, source: state.source, language: 'en' }),
      409, 'VERSION_CONFLICT', { currentVersion: 0 })
    await expectError(await f.account.api(f.path, 'POST', { version: 0, source: 'v1:0:0:0:0:' + '0'.repeat(64), language: 'en' }),
      409, 'VERSION_CONFLICT', { currentVersion: 0 })
    await expectError(await f.account.api(f.path, 'POST', { version: 0, source: state.source, language: 'en', text: 'x' }),
      400, 'VALIDATION')
    expect(fx.run).not.toHaveBeenCalled()

    vi.mocked(fx.run).mockResolvedValue(gemmaResult({ prose: 'wrong field' }))
    await expectError(await f.account.api(f.path, 'POST', { version: 0, source: state.source, language: 'en' }),
      502, 'BAD_INFERENCE')
    expect(await getState(f)).toMatchObject({ version: 0, text: '' })
  })

  it('discards a draft when a chapter summary moves during inference', async () => {
    const f = await volumeFixture()
    await saveChapterSummary(f.account, f.chapters[0], 'Eligible summary.')
    const state = await getState(f)
    vi.mocked(fx.run).mockImplementation(async () => {
      await fx.env.DB.prepare('UPDATE chapter_summaries SET version = version + 1 WHERE chapter_id = ?')
        .bind(f.chapters[0].id).run()
      return gemmaResult({ summary: 'Late volume draft' })
    })
    await expectError(await f.account.api(f.path, 'POST', { version: 0, source: state.source, language: 'en' }),
      409, 'VERSION_CONFLICT', { currentVersion: 0 })
    expect(await getState(f)).toMatchObject({ version: 0, text: '' })
  })

  it('changes the source token when summaries move or chapter order changes', async () => {
    const f = await volumeFixture()
    const first = await saveChapterSummary(f.account, f.chapters[0], 'Alpha summary text.')
    const second = await saveChapterSummary(f.account, f.chapters[1], 'Bravo summary text.')
    const before = await getState(f)

    // Swapping the two summary texts bumps both summary revisions.
    const swappedFirst = await saveChapterSummary(f.account, f.chapters[0], 'Bravo summary text.', first.version)
    await saveChapterSummary(f.account, f.chapters[1], 'Alpha summary text.', second.version)
    const swapped = await getState(f)
    expect(swapped.source).not.toBe(before.source)

    // Moving the summary off the first chapter changes the token again.
    await saveChapterSummary(f.account, f.chapters[0], '', swappedFirst.version)
    const moved = await getState(f)
    expect(moved.source).not.toBe(swapped.source)
    expect(moved).toMatchObject({ included: 1, total: 3 })

    // Chapter order is part of the fingerprint: swapping the first two
    // positions in storage must move the token even though no versions change.
    const [ch0, ch1] = f.chapters
    await fx.env.DB.prepare('UPDATE chapters SET position = 999 WHERE id = ?').bind(ch0.id).run()
    await fx.env.DB.prepare('UPDATE chapters SET position = 1 WHERE id = ?').bind(ch1.id).run()
    await fx.env.DB.prepare('UPDATE chapters SET position = 2 WHERE id = ?').bind(ch0.id).run()
    expect((await getState(f)).source).not.toBe(moved.source)
  })

  it('answers 404/409 before the AI gate and 503 for an empty draft when inference is off', async () => {
    const f = await volumeFixture()
    const state = await getState(f)
    const disabled = { ...fx.env, AI_ENABLED: 'false' }
    const url = `${fx.origin}${f.path}`
    const ownerHeaders = {
      origin: fx.origin, cookie: f.account.cookie, 'content-type': 'application/json',
      'x-inku-user': f.account.userId,
    }
    await expectError(await app.request(url, {
      method: 'POST', headers: ownerHeaders,
      body: JSON.stringify({ version: 9, source: state.source, language: 'en' }),
    }, disabled), 409, 'VERSION_CONFLICT', { currentVersion: 0 })
    await expectError(await app.request(url, {
      method: 'POST', headers: ownerHeaders,
      body: JSON.stringify({ version: 0, source: state.source, language: 'en' }),
    }, disabled), 503, 'DEPENDENCY_UNAVAILABLE')

    const foreign = await fx.anotherUser()
    await expectError(await app.request(url, {
      method: 'POST',
      headers: {
        origin: fx.origin, cookie: foreign.cookie, 'content-type': 'application/json',
        'x-inku-user': foreign.userId,
      },
      body: JSON.stringify({ version: 0, source: state.source, language: 'en' }),
    }, disabled), 404, 'NOT_FOUND')
    expect(fx.run).not.toHaveBeenCalled()
  })

  it('hides foreign or missing volumes and requires session and origin', async () => {
    const f = await volumeFixture()
    const foreign = await fx.anotherUser()
    const foreignSource = 'v1:0:0:0:0:' + '0'.repeat(64)
    await expectError(await foreign.api(f.path), 404, 'NOT_FOUND')
    await expectError(await foreign.api(f.path, 'PUT', { version: 0, source: foreignSource, text: 'x' }), 404, 'NOT_FOUND')
    await expectError(await foreign.api(f.path, 'POST', { version: 0, source: foreignSource, language: 'en' }), 404, 'NOT_FOUND')
    expect(fx.run).not.toHaveBeenCalled()
    await expectError(await f.account.api('/api/volumes/not-a-uuid/summary'), 404, 'NOT_FOUND')
    await expectError(await f.account.api(`/api/volumes/${crypto.randomUUID()}/summary`), 404, 'NOT_FOUND')

    const url = `${fx.origin}${f.path}`
    await expectError(await app.request(url, { headers: { origin: fx.origin } }, fx.env), 401, 'UNAUTHENTICATED')
    const state = await getState(f)
    await expectError(await app.request(url, {
      method: 'PUT',
      headers: { origin: 'https://foreign.example.test', cookie: f.account.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 0, source: state.source, text: 'x' }),
    }, fx.env), 403, 'FORBIDDEN_ORIGIN')
  })

  it('cascades the summary row when its volume is deleted', async () => {
    const f = await volumeFixture()
    const state = await getState(f)
    const saved = await f.account.api(f.path, 'PUT', { version: 0, source: state.source, text: 'To be cascaded' })
    expect(saved.status).toBe(200)
    await fx.env.DB.prepare('DELETE FROM volumes WHERE id = ?').bind(f.volume.id).run()
    expect(await fx.env.DB.prepare('SELECT count(*) AS total FROM volume_summaries WHERE volume_id = ?')
      .bind(f.volume.id).first<number>('total')).toBe(0)
    await expectError(await f.account.api(f.path), 404, 'NOT_FOUND')
  })
})

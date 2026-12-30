import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CHAPTER_HISTORY_LIMIT, type ChapterDetail, type ChapterSaved, type ChapterVersionDetail,
  type ChapterVersionList,
} from '../shared/contracts'
import { DEFAULT_DOC, type ProseDocument } from '../shared/document'
import app from '../worker/index'
import { knowledgeFixture } from './knowledgeFixture'

type Fixture = Awaited<ReturnType<typeof knowledgeFixture>>
let fx: Fixture

const doc = (text: string): ProseDocument => ({
  type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

async function readJson<T>(response: Response) {
  return await response.json() as T
}

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

async function freshChapter() {
  const account = await fx.anotherUser()
  const [volume] = account.story.volumes
  const [chapter] = volume.chapters
  const versionsPath = `/api/chapters/${chapter.id}/versions`
  return { ...account, chapter, versionsPath, chapterPath: `/api/chapters/${chapter.id}` }
}

beforeAll(async () => {
  fx = await knowledgeFixture()
}, 60_000)

afterAll(async () => {
  await fx.dispose()
})

describe('M40 chapter version history', { timeout: 60_000 }, () => {
  it('lists the current saved version and hides history from other accounts', async () => {
    const f = await freshChapter()
    const other = await freshChapter()

    const listed = await f.api(f.versionsPath)
    expect(listed.status).toBe(200)
    expect(listed.headers.get('Cache-Control')).toBe('private, no-store')
    const history = await readJson<ChapterVersionList>(listed)
    expect(history).toEqual({
      currentVersion: 1,
      versions: [{
        version: 1, title: 'Chapter 1', schemaVersion: 1,
        createdAt: expect.any(Number), updatedAt: expect.any(Number), current: true,
      }],
    })
    expect(history.versions[0].createdAt).toBe(history.versions[0].updatedAt)

    const detail = await f.api(`${f.versionsPath}/1`)
    expect(detail.status).toBe(200)
    expect(await detail.json()).toEqual({ ...history.versions[0], content: DEFAULT_DOC })

    const url = `${fx.origin}${f.versionsPath}`
    await expectError(await app.request(url, undefined, fx.env), 401, 'UNAUTHENTICATED')
    await expectError(await app.request(`${url}/1`, undefined, fx.env), 401, 'UNAUTHENTICATED')
    await expectError(await other.api(f.versionsPath), 404, 'NOT_FOUND')
    await expectError(await other.api(`${f.versionsPath}/1`), 404, 'NOT_FOUND')
    await expectError(await f.api('/api/chapters/not-a-uuid/versions'), 404, 'NOT_FOUND')
    await expectError(await f.api('/api/chapters/not-a-uuid/versions/1'), 404, 'NOT_FOUND')
    for (const version of ['0', '01', '-1', '1.5', 'abc', '9007199254740992']) {
      await expectError(await f.api(`${f.versionsPath}/${version}`), 404, 'NOT_FOUND')
    }
    await expectError(await f.api(`${f.versionsPath}/2`), 404, 'NOT_FOUND')
  })

  it('archives replaced snapshots and never archives a stale or invalid save', async () => {
    const f = await freshChapter()

    const firstSave = await f.api(f.chapterPath, 'PUT', {
      version: 1, title: 'Opening draft', content: doc('First saved draft.'),
    })
    expect(firstSave.status).toBe(200)
    expect((await readJson<ChapterSaved>(firstSave)).version).toBe(2)
    const secondSave = await f.api(f.chapterPath, 'PUT', {
      version: 2, title: 'Second draft', content: doc('Second saved draft.'),
    })
    expect(secondSave.status).toBe(200)
    expect((await readJson<ChapterSaved>(secondSave)).version).toBe(3)

    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.currentVersion).toBe(3)
    expect(listed.versions.map(({ version, title, current }) => ({ version, title, current }))).toEqual([
      { version: 3, title: 'Second draft', current: true },
      { version: 2, title: 'Opening draft', current: false },
      { version: 1, title: 'Chapter 1', current: false },
    ])
    expect(listed.versions.every((entry) => entry.schemaVersion === 1)).toBe(true)

    expect(await readJson<ChapterVersionDetail>(await f.api(`${f.versionsPath}/1`))).toMatchObject({
      version: 1, title: 'Chapter 1', current: false, content: DEFAULT_DOC,
    })
    expect(await readJson<ChapterVersionDetail>(await f.api(`${f.versionsPath}/2`))).toMatchObject({
      version: 2, title: 'Opening draft', current: false, content: doc('First saved draft.'),
    })
    expect(await readJson<ChapterVersionDetail>(await f.api(`${f.versionsPath}/3`))).toMatchObject({
      version: 3, title: 'Second draft', current: true, content: doc('Second saved draft.'),
    })

    await expectError(await f.api(f.chapterPath, 'PUT', {
      version: 1, title: 'Stale overwrite', content: doc('Overwrite'),
    }), 409, 'VERSION_CONFLICT', { currentVersion: 3 })
    await expectError(await f.api(f.chapterPath, 'PUT', {
      version: 3, content: { type: 'doc', content: [{ type: 'codeBlock' }] },
    }), 400, 'VALIDATION')

    expect(await readJson<ChapterVersionList>(await f.api(f.versionsPath))).toEqual(listed)
    expect(await readJson<ChapterDetail>(await f.api(f.chapterPath))).toMatchObject({
      version: 3, title: 'Second draft', content: doc('Second saved draft.'),
    })
  })

  it('keeps exactly one snapshot when concurrent saves race at the same version', async () => {
    const f = await freshChapter()
    const responses = await Promise.all([
      f.api(f.chapterPath, 'PUT', { version: 1, title: 'Race A', content: doc('Race A content.') }),
      f.api(f.chapterPath, 'PUT', { version: 1, title: 'Race B', content: doc('Race B content.') }),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    const winner = responses.find((response) => response.status === 200)!
    expect((await readJson<ChapterSaved>(winner)).version).toBe(2)

    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.currentVersion).toBe(2)
    expect(listed.versions.map((entry) => entry.version)).toEqual([2, 1])
    expect(await readJson<ChapterVersionDetail>(await f.api(`${f.versionsPath}/1`))).toMatchObject({
      version: 1, title: 'Chapter 1', current: false, content: DEFAULT_DOC,
    })
  })

  it('retains the latest bounded set of previous versions', async () => {
    const f = await freshChapter()
    const now = 1_700_000_000_000
    const statements = Array.from({ length: CHAPTER_HISTORY_LIMIT }, (_, index) => {
      const version = index + 1
      return fx.env.DB.prepare(`
        INSERT INTO chapter_versions
          (chapter_id, version, title, content_json, schema_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
      `).bind(f.chapter.id, version, `Draft ${version}`, JSON.stringify(doc(`Archived ${version}`)), now + version, now + version)
    })
    await fx.env.DB.batch([
      fx.env.DB.prepare(`
        UPDATE chapters SET version = ?, title = ?, content_json = ?, updated_at = ? WHERE id = ?
      `).bind(CHAPTER_HISTORY_LIMIT + 1, 'Before prune', JSON.stringify(doc('Before prune')), now + 1000, f.chapter.id),
      ...statements,
    ])

    const saved = await f.api(f.chapterPath, 'PUT', {
      version: CHAPTER_HISTORY_LIMIT + 1, title: 'Latest', content: doc('Latest content.'),
    })
    expect(saved.status).toBe(200)
    expect((await readJson<ChapterSaved>(saved)).version).toBe(CHAPTER_HISTORY_LIMIT + 2)

    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.versions).toHaveLength(CHAPTER_HISTORY_LIMIT + 1)
    expect(listed.versions[0]).toMatchObject({ version: CHAPTER_HISTORY_LIMIT + 2, title: 'Latest', current: true })
    expect(listed.versions.at(-1)).toMatchObject({ version: 2, title: 'Draft 2', current: false })
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(CHAPTER_HISTORY_LIMIT)
    await expectError(await f.api(`${f.versionsPath}/1`), 404, 'NOT_FOUND')
    expect(await readJson<ChapterVersionDetail>(await f.api(`${f.versionsPath}/2`))).toMatchObject({
      version: 2, title: 'Draft 2', content: doc('Archived 2'),
    })
  })

  it('removes archived versions when their story is deleted', async () => {
    const f = await freshChapter()
    expect((await f.api(f.chapterPath, 'PUT', {
      version: 1, content: doc('Saved once.'),
    })).status).toBe(200)
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(1)

    expect((await f.api(`/api/stories/${f.story.id}`, 'DELETE')).status).toBe(204)
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(0)
    await expectError(await f.api(f.versionsPath), 404, 'NOT_FOUND')
  })
})

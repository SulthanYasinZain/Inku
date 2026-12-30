import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CHAPTER_HISTORY_LIMIT, type ChapterDetail, type ChapterRestored, type ChapterSaved,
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
  return {
    ...account, volume, chapter, versionsPath,
    chapterPath: `/api/chapters/${chapter.id}`,
    restorePath: (version: number | string) => `${versionsPath}/${version}/restore`,
  }
}

async function seedThreeVersions(f: Awaited<ReturnType<typeof freshChapter>>) {
  const first = await f.api(f.chapterPath, 'PUT', {
    version: 1, title: 'First draft', content: doc('First saved prose.'),
  })
  expect(first.status).toBe(200)
  expect((await readJson<ChapterSaved>(first)).version).toBe(2)
  const second = await f.api(f.chapterPath, 'PUT', {
    version: 2, title: 'Second draft', content: doc('Second saved prose.'),
  })
  expect(second.status).toBe(200)
  expect((await readJson<ChapterSaved>(second)).version).toBe(3)
}

beforeAll(async () => {
  fx = await knowledgeFixture()
}, 60_000)

afterAll(async () => {
  await fx.dispose()
})

describe('M42 explicit chapter restore', { timeout: 60_000 }, () => {
  it('restores an archived snapshot as a new current version and preserves the replaced current snapshot', async () => {
    const f = await freshChapter()
    await seedThreeVersions(f)

    const restoredResponse = await f.api(f.restorePath(2), 'POST', { version: 3 })
    expect(restoredResponse.status).toBe(200)
    expect(restoredResponse.headers.get('Cache-Control')).toBe('private, no-store')
    const restored = await readJson<ChapterRestored>(restoredResponse)
    expect(restored).toEqual({
      id: f.chapter.id,
      storyId: f.story.id,
      volumeId: f.volume.id,
      position: 1,
      title: 'First draft',
      schemaVersion: 1,
      version: 4,
      updatedAt: expect.any(Number),
      content: doc('First saved prose.'),
      restoredFrom: 2,
    })

    expect(await readJson<ChapterDetail>(await f.api(f.chapterPath))).toEqual({
      id: restored.id,
      storyId: restored.storyId,
      volumeId: restored.volumeId,
      position: restored.position,
      title: restored.title,
      schemaVersion: restored.schemaVersion,
      version: restored.version,
      updatedAt: restored.updatedAt,
      content: restored.content,
    })

    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.currentVersion).toBe(4)
    expect(listed.versions.map(({ version, title, current }) => ({ version, title, current }))).toEqual([
      { version: 4, title: 'First draft', current: true },
      { version: 3, title: 'Second draft', current: false },
      { version: 2, title: 'First draft', current: false },
      { version: 1, title: 'Chapter 1', current: false },
    ])
    expect(await readJson(await f.api(`${f.versionsPath}/3`))).toMatchObject({
      version: 3, title: 'Second draft', current: false, content: doc('Second saved prose.'),
    })
    expect(await readJson(await f.api(`${f.versionsPath}/2`))).toMatchObject({
      version: 2, title: 'First draft', current: false, content: doc('First saved prose.'),
    })
    expect(await readJson(await f.api(`${f.versionsPath}/4`))).toMatchObject({
      version: 4, title: 'First draft', current: true, content: doc('First saved prose.'),
    })
  })

  it('rejects malformed restore requests, foreign access, and non-archived targets without changing the chapter', async () => {
    const f = await freshChapter()
    const other = await freshChapter()
    const saved = await f.api(f.chapterPath, 'PUT', { version: 1, content: doc('Saved once.') })
    expect(saved.status).toBe(200)
    expect((await readJson<ChapterSaved>(saved)).version).toBe(2)

    const url = `${fx.origin}${f.restorePath(1)}`
    await expectError(await app.request(url, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: fx.origin },
      body: JSON.stringify({ version: 2 }),
    }, fx.env), 401, 'UNAUTHENTICATED')
    await expectError(await app.request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'https://foreign.example.test',
        cookie: f.cookie, 'X-Inku-User': f.userId,
      },
      body: JSON.stringify({ version: 2 }),
    }, fx.env), 403, 'FORBIDDEN_ORIGIN')
    await expectError(await other.api(f.restorePath(1), 'POST', { version: 2 }), 404, 'NOT_FOUND')
    await expectError(await f.api('/api/chapters/not-a-uuid/versions/1/restore', 'POST', { version: 2 }), 404, 'NOT_FOUND')
    for (const target of ['0', '01', '-1', '1.5', 'abc', '9007199254740992']) {
      await expectError(await f.api(f.restorePath(target), 'POST', { version: 2 }), 404, 'NOT_FOUND')
    }
    await expectError(await f.api(f.restorePath(99), 'POST', { version: 2 }), 404, 'NOT_FOUND')
    await expectError(await f.api(f.restorePath(2), 'POST', { version: 2 }), 404, 'NOT_FOUND')

    await expectError(await f.api(f.restorePath(1), 'POST'), 400, 'VALIDATION')
    for (const body of [
      {}, { version: 0 }, { version: -1 }, { version: 1.5 }, { version: '2' }, { version: null },
      { version: 2 ** 53 }, { version: true },
    ]) {
      await expectError(await f.api(f.restorePath(1), 'POST', body), 400, 'VALIDATION')
    }

    expect(await readJson<ChapterVersionList>(await f.api(f.versionsPath))).toMatchObject({
      currentVersion: 2,
      versions: [{ version: 2, current: true }, { version: 1, current: false }],
    })
    expect(await readJson<ChapterDetail>(await f.api(f.chapterPath))).toMatchObject({
      version: 2, content: doc('Saved once.'),
    })
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(1)
  })

  it('reports a stale restore conflict and never prunes on failed saves or stale restores', async () => {
    const f = await freshChapter()
    const now = 1_700_000_000_000
    const extra = Array.from({ length: CHAPTER_HISTORY_LIMIT + 5 }, (_, index) => {
      const version = index + 1
      return fx.env.DB.prepare(`
        INSERT INTO chapter_versions
          (chapter_id, version, title, content_json, schema_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
      `).bind(f.chapter.id, version, `Draft ${version}`, JSON.stringify(doc(`Draft ${version}`)), now + version, now + version)
    })
    await fx.env.DB.batch([
      fx.env.DB.prepare(`
        UPDATE chapters SET version = ?, title = ?, content_json = ?, updated_at = ? WHERE id = ?
      `).bind(CHAPTER_HISTORY_LIMIT + 6, 'Current', JSON.stringify(doc('Current')), now + 1000, f.chapter.id),
      ...extra,
    ])
    const before = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    const archivedCount = async () => await fx.env.DB.prepare(
      'SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?',
    ).bind(f.chapter.id).first<number>('count')
    expect(await archivedCount()).toBe(CHAPTER_HISTORY_LIMIT + 5)

    await expectError(await f.api(f.chapterPath, 'PUT', {
      version: CHAPTER_HISTORY_LIMIT + 5, title: 'Stale save', content: doc('Stale save.'),
    }), 409, 'VERSION_CONFLICT', { currentVersion: CHAPTER_HISTORY_LIMIT + 6 })
    expect(await archivedCount()).toBe(CHAPTER_HISTORY_LIMIT + 5)

    await expectError(await f.api(f.restorePath(2), 'POST', { version: CHAPTER_HISTORY_LIMIT + 5 }),
      409, 'VERSION_CONFLICT', { currentVersion: CHAPTER_HISTORY_LIMIT + 6 })
    expect(await archivedCount()).toBe(CHAPTER_HISTORY_LIMIT + 5)
    expect(await readJson<ChapterVersionList>(await f.api(f.versionsPath))).toEqual(before)
  })

  it('keeps exactly one successful restore when a restore and a save race at the same version', async () => {
    const f = await freshChapter()
    await seedThreeVersions(f)
    const [restore, save] = await Promise.all([
      f.api(f.restorePath(1), 'POST', { version: 3 }),
      f.api(f.chapterPath, 'PUT', { version: 3, title: 'Race save', content: doc('Race save prose.') }),
    ])
    expect([restore.status, save.status].sort()).toEqual([200, 409])
    const wonRestore = restore.status === 200
    const winner = wonRestore ? restore : save
    const body = await readJson<ChapterRestored & ChapterSaved>(winner)
    expect(body.version).toBe(4)

    const current = await readJson<ChapterDetail>(await f.api(f.chapterPath))
    if (wonRestore) {
      expect(current).toMatchObject({ version: 4, title: 'Chapter 1', content: DEFAULT_DOC })
    } else {
      expect(current).toMatchObject({ version: 4, title: 'Race save', content: doc('Race save prose.') })
    }
    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.currentVersion).toBe(4)
    expect(listed.versions.map((entry) => entry.version)).toEqual([4, 3, 2, 1])
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(3)
  })

  it('rejects corrupted or unsupported archived snapshots without touching current state', async () => {
    const f = await freshChapter()
    expect((await f.api(f.chapterPath, 'PUT', { version: 1, content: doc('Safe current.') })).status).toBe(200)

    await fx.env.DB.prepare('UPDATE chapter_versions SET content_json = ? WHERE chapter_id = ? AND version = 1')
      .bind(JSON.stringify({ type: 'doc', content: [{ type: 'codeBlock' }] }), f.chapter.id).run()
    await expectError(await f.api(f.restorePath(1), 'POST', { version: 2 }), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(await readJson<ChapterVersionList>(await f.api(f.versionsPath))).toMatchObject({
      currentVersion: 2,
      versions: [{ version: 2, title: 'Chapter 1', current: true }, { version: 1, current: false }],
    })

    await fx.env.DB.prepare('UPDATE chapter_versions SET content_json = ?, schema_version = 2 WHERE chapter_id = ? AND version = 1')
      .bind(JSON.stringify(DEFAULT_DOC), f.chapter.id).run()
    await expectError(await f.api(f.restorePath(1), 'POST', { version: 2 }), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(await readJson<ChapterDetail>(await f.api(f.chapterPath))).toMatchObject({
      version: 2, content: doc('Safe current.'),
    })
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(1)
  })

  it('retains only the latest bounded history after a restore', async () => {
    const f = await freshChapter()
    const now = 1_700_000_000_000
    const statements = Array.from({ length: CHAPTER_HISTORY_LIMIT }, (_, index) => {
      const version = index + 1
      return fx.env.DB.prepare(`
        INSERT INTO chapter_versions
          (chapter_id, version, title, content_json, schema_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
      `).bind(f.chapter.id, version, `Archived ${version}`, JSON.stringify(doc(`Archived ${version}`)), now + version, now + version)
    })
    await fx.env.DB.batch([
      fx.env.DB.prepare(`
        UPDATE chapters SET version = ?, title = ?, content_json = ?, updated_at = ? WHERE id = ?
      `).bind(CHAPTER_HISTORY_LIMIT + 1, 'Before restore', JSON.stringify(doc('Before restore')), now + 1000, f.chapter.id),
      ...statements,
    ])

    const response = await f.api(f.restorePath(1), 'POST', { version: CHAPTER_HISTORY_LIMIT + 1 })
    expect(response.status).toBe(200)
    expect(await readJson<ChapterRestored>(response)).toMatchObject({
      version: CHAPTER_HISTORY_LIMIT + 2, title: 'Archived 1', content: doc('Archived 1'), restoredFrom: 1,
    })

    const listed = await readJson<ChapterVersionList>(await f.api(f.versionsPath))
    expect(listed.currentVersion).toBe(CHAPTER_HISTORY_LIMIT + 2)
    expect(listed.versions).toHaveLength(CHAPTER_HISTORY_LIMIT + 1)
    expect(listed.versions[0]).toMatchObject({
      version: CHAPTER_HISTORY_LIMIT + 2, title: 'Archived 1', current: true,
    })
    expect(listed.versions.at(-1)).toMatchObject({ version: 2, title: 'Archived 2', current: false })
    expect(await fx.env.DB.prepare('SELECT COUNT(*) AS count FROM chapter_versions WHERE chapter_id = ?')
      .bind(f.chapter.id).first<number>('count')).toBe(CHAPTER_HISTORY_LIMIT)
    await expectError(await f.api(`${f.versionsPath}/1`), 404, 'NOT_FOUND')
    await expectError(await f.api(f.restorePath(1), 'POST', { version: CHAPTER_HISTORY_LIMIT + 2 }), 404, 'NOT_FOUND')
  })
})

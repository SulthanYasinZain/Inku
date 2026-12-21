import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { makeSignature } from 'better-auth/crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import {
  STORY_COVER_COLORS, type ChapterDetail, type ChapterMetadata, type ChapterSaved,
  type StoryDetail, type StoryExportPage, type StoryList, type VolumeMetadata,
} from '../shared/contracts'
import { CHAPTER_MAX_BYTES, DEFAULT_DOC, measureBytes } from '../shared/document'
import { createAuth, type AuthEnv } from '../worker/auth'
import app from '../worker/index'

const origin = 'http://localhost:5173'
const secret = 'test-fixture-only-not-for-deployment'
const noStore = 'private, no-store'
const googleFixture = { method: 'oauth', oauth: { providerId: 'google' } }
let proxy: PlatformProxy<Pick<AuthEnv, 'DB'>>
let env: AuthEnv
const legacyStoryId = '00000000-0000-4000-8000-000000000003'
let legacyCookie: string

async function writer(email = `${crypto.randomUUID()}@example.test`) {
  const auth = await createAuth(env).$context
  const user = await auth.internalAdapter.createUser({ email, name: 'Test Writer', emailVerified: true }, googleFixture)
  const session = await auth.internalAdapter.createSession(user.id)
  const signedToken = `${session.token}.${await makeSignature(session.token, secret)}`
  return {
    user,
    cookie: `${auth.authCookies.sessionToken.name}=${encodeURIComponent(signedToken)}`,
  }
}

function api(path: string, method = 'GET', cookie?: string, body?: unknown) {
  const headers = new Headers({ origin })
  if (cookie) headers.set('cookie', cookie)
  if (body !== undefined) headers.set('content-type', 'application/json')
  return app.request(`${origin}/api${path}`, { method, headers, body: JSON.stringify(body) }, env)
}

function stories(path = '', method = 'GET', cookie?: string, body?: unknown) {
  return api(`/stories${path}`, method, cookie, body)
}

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe(noStore)
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

async function readJson<T>(response: Response) {
  return await response.json() as T
}

async function readStory(response: Response) {
  return (await readJson<{ story: StoryDetail }>(response)).story
}

beforeAll(async () => {
  proxy = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [] })
  env = { DB: proxy.env.DB, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret }
  for (const file of ['0001_auth.sql', '0002_writing.sql', '0003_story_cover.sql']) {
    if (file === '0003_story_cover.sql') {
      const { user, cookie } = await writer()
      legacyCookie = cookie
      await env.DB.prepare('INSERT INTO stories VALUES (?, ?, 1, ?, 1, 1)')
        .bind(legacyStoryId, user.id, 'Existing story').run()
    }
    const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8')
    await env.DB.batch(sql.split(';').map((statement) => statement.trim()).filter(Boolean)
      .map((statement) => env.DB.prepare(statement)))
  }
}, 20_000)

afterAll(async () => {
  await proxy?.dispose()
})

it('serves a public health check and uncached JSON for unknown API routes', async () => {
  const health = await app.request('/api/health')
  expect(health.status).toBe(200)
  expect(health.headers.get('Cache-Control')).toBe(noStore)
  expect(await health.json()).toEqual({ ok: true, service: 'inku' })

  for (const path of ['/api', '/api/missing', '/api/auth/missing']) {
    const missing = await app.request(path, undefined, env)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('Cache-Control')).toBe(noStore)
    expect(await missing.json()).toEqual({
      error: { code: 'NOT_FOUND', requestId: expect.any(String) },
    })
  }
})

it('supports signed-out, persisted D1 sessions, and sign-out', async () => {
  const sessionUrl = `${origin}/api/auth/get-session`
  const signedOut = await app.request(sessionUrl, undefined, env)
  expect(signedOut.status).toBe(200)
  expect(signedOut.headers.get('Cache-Control')).toBe(noStore)
  expect(await signedOut.json()).toBeNull()

  const email = 'writer@example.test'
  const { user, cookie } = await writer(email)
  const signedIn = await app.request(sessionUrl, { headers: { cookie } }, env)
  expect(signedIn.status).toBe(200)
  expect(await signedIn.json()).toMatchObject({ user: { email }, session: { userId: user.id } })

  const signOut = await app.request(`${origin}/api/auth/sign-out`, {
    method: 'POST',
    headers: { cookie, origin },
  }, env)
  expect(signOut.status).toBe(200)
  expect(signOut.headers.get('Set-Cookie')).toContain('Max-Age=0')
  const revoked = await app.request(sessionUrl, { headers: { cookie } }, env)
  expect(await revoked.json()).toBeNull()
  await expectError(await stories('', 'GET', cookie), 401, 'UNAUTHENTICATED')
})

it('enables the dashboard only with a key and keeps the auth health endpoint available', async () => {
  const configured = { ...env, BETTER_AUTH_API_KEY: 'dashboard-test-fixture' }
  expect((await createAuth(env).$context).hasPlugin('dash')).toBe(false)
  expect((await createAuth(configured).$context).hasPlugin('dash')).toBe(true)

  const health = await app.request(`${origin}/api/auth/ok`, undefined, configured)
  expect(health.status).toBe(200)
  expect(await health.json()).toEqual({ ok: true })
})

it('requires both Google bindings and starts OAuth with secure production cookies', async () => {
  const partialEnv = { ...env, GOOGLE_CLIENT_ID: 'test-client' }
  const config = await app.request('/api/auth-config', undefined, partialEnv)
  expect(await config.json()).toEqual({ googleConfigured: false })
  expect(config.headers.get('Cache-Control')).toBe(noStore)

  const production = 'https://inku.mavetro.tech'
  const configured = {
    ...partialEnv,
    BETTER_AUTH_URL: production,
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
  }
  const enabled = await app.request('/api/auth-config', undefined, configured)
  expect(await enabled.json()).toEqual({ googleConfigured: true })

  const begin = await app.request(`${production}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin: production },
    body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
  }, configured)
  expect(begin.status).toBe(200)
  expect(begin.headers.get('Cache-Control')).toBe(noStore)
  const authorize = new URL((await readJson<{ url: string }>(begin)).url)
  expect(authorize.origin).toBe('https://accounts.google.com')
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${production}/api/auth/callback/google`)
  expect(authorize.searchParams.get('access_type')).toBe('online')
  expect(begin.headers.get('Set-Cookie')).toMatch(/HttpOnly/i)
  expect(begin.headers.get('Set-Cookie')).toMatch(/SameSite=Lax/i)
  expect(begin.headers.get('Set-Cookie')).toMatch(/;\s*Secure/i)
})

it('enforces writing limits and ownership cascades in D1', async () => {
  const { internalAdapter } = await createAuth(env).$context
  const user = await internalAdapter.createUser({
    email: 'schema@example.test',
    name: 'Schema fixture',
    emailVerified: true,
  }, googleFixture)
  const db = env.DB
  const story = db.prepare('INSERT INTO stories (id, user_id, slot, title, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
  await expect(story.bind('invalid', user.id, 6, 'Story').run()).rejects.toThrow(/CHECK/)
  await story.bind('s', user.id, 1, 'Story').run()
  await expect(story.bind('duplicate', user.id, 1, 'Story').run()).rejects.toThrow(/UNIQUE/)

  await db.prepare("INSERT INTO volumes VALUES ('v', 's', 1, 'Volume', 1, 1)").run()
  const chapter = db.prepare("INSERT INTO chapters VALUES ('c', 'v', 1, 'Chapter', ?, 1, 1, 1, 1)")
  await expect(chapter.bind('invalid JSON').run()).rejects.toThrow(/CHECK/)
  await expect(chapter.bind(JSON.stringify('é'.repeat(250_000))).run()).rejects.toThrow(/CHECK/)
  await chapter.bind('{}').run()
  await db.prepare('DELETE FROM "user" WHERE id = ?').bind(user.id).run()
  expect(await db.prepare('SELECT count(*) AS total FROM chapters').first<number>('total')).toBe(0)

  const usage = db.prepare("INSERT INTO ai_usage_daily VALUES ('2026-12-20', ?, ?)")
  await usage.bind('global', 100).run()
  await usage.bind('u:writer', 10).run()
  await expect(usage.bind('u:over-quota', 11).run()).rejects.toThrow(/CHECK/)
  await expect(db.prepare("UPDATE ai_usage_daily SET request_count = 101 WHERE subject_key = 'global'")
    .run()).rejects.toThrow(/CHECK/)
})

// These integration cases can make dozens of sequential authenticated requests to
// a separate local D1 process. Allow for slower machines without changing unit-test limits.
const integration = { timeout: 30_000 }

describe('private stories', integration, () => {
  it('requires a persisted Better Auth session on every route', async () => {
    const path = `/${crypto.randomUUID()}`
    for (const response of [
      await stories(),
      await stories('', 'POST', undefined, {}),
      await stories(path),
      await stories(path, 'PATCH', undefined, { title: 'New title' }),
      await stories(path, 'DELETE'),
    ]) {
      await expectError(response, 401, 'UNAUTHENTICATED')
    }
    const { cookie } = await writer()
    await expectError(await stories('', 'GET', `${cookie}bad`), 401, 'UNAUTHENTICATED')
  })

  it('creates the default outline in D1 and excludes content and owner data from responses', async () => {
    const { cookie } = await writer()
    expect(await (await stories('', 'GET', cookie)).json()).toEqual({ stories: [], limit: 5 })

    const response = await stories('', 'POST', cookie, {})
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe(noStore)
    const story = await readStory(response)
    const timestamp = expect.any(Number)
    const metadata = { id: expect.any(String), createdAt: timestamp, updatedAt: timestamp }
    expect(story).toEqual({
      ...metadata, title: 'Untitled', coverColor: 'stone', slot: 1,
      volumeCount: 1, chapterCount: 1,
      volumes: [{
        ...metadata, title: 'Volume 1', position: 1, chapterCount: 1,
        chapters: [{ ...metadata, title: 'Chapter 1', position: 1, version: 1, schemaVersion: 1 }],
      }],
    })

    const [volume] = story.volumes
    const [chapter] = volume.chapters
    const stored = await env.DB.prepare('SELECT content_json FROM chapters WHERE id = ?')
      .bind(chapter.id).first<string>('content_json')
    expect(JSON.parse(stored!)).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    await env.DB.prepare("INSERT INTO volumes VALUES (?, ?, 2, 'Volume 2', 1, 1)")
      .bind(crypto.randomUUID(), story.id).run()
    await env.DB.prepare("INSERT INTO chapters VALUES (?, ?, 2, 'Chapter 2', ?, 1, 1, 1, 1)")
      .bind(crypto.randomUUID(), volume.id, '{}').run()

    const detail = await stories(`/${story.id}`, 'GET', cookie)
    expect(detail.status).toBe(200)
    const outlined = await readStory(detail)
    expect(outlined.coverColor).toBe('stone')
    expect(outlined.volumes.map((volume) => volume.position)).toEqual([1, 2])
    expect(outlined).toMatchObject({ volumeCount: 2, chapterCount: 2 })
    expect(outlined.volumes.map((volume) => volume.chapterCount)).toEqual([2, 0])
    expect(outlined.volumes[0].chapters.map((chapter) => chapter.position)).toEqual([1, 2])
    expect(outlined.volumes[0].chapters[0]).toEqual(chapter)
    expect(JSON.stringify(outlined)).not.toMatch(/content|user_id/)

    const list = await stories('', 'GET', cookie)
    expect(list.status).toBe(200)
    expect(list.headers.get('Cache-Control')).toBe(noStore)
    expect(await list.json()).toEqual({
      stories: [{
        id: story.id, title: story.title, coverColor: 'stone', slot: 1, createdAt: story.createdAt, updatedAt: story.updatedAt,
        volumeCount: 2, chapterCount: 2,
      }],
      limit: 5,
    })
  })

  it('returns STORY_LIMIT for a sixth story and reuses the first free slot after deletion', async () => {
    const { cookie } = await writer()
    const created = []
    for (let slot = 1; slot <= 5; slot++) {
      const response = await stories('', 'POST', cookie, { title: `Story ${slot}` })
      expect(response.status).toBe(201)
      const story = await readStory(response)
      expect(story.slot).toBe(slot)
      created.push(story.id)
    }
    await expectError(await stories('', 'POST', cookie, {}), 409, 'STORY_LIMIT')
    expect((await stories(`/${created[1]}`, 'DELETE', cookie)).status).toBe(204)
    expect((await stories(`/${created[3]}`, 'DELETE', cookie)).status).toBe(204)
    const replacement = await stories('', 'POST', cookie, {})
    expect(replacement.status).toBe(201)
    expect((await readStory(replacement)).slot).toBe(2)
  })

  it('allocates unique slots and exactly one starter outline each under concurrent creates', async () => {
    const { cookie } = await writer()
    const responses = await Promise.all(Array.from({ length: 12 }, () => stories('', 'POST', cookie, {})))
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 201, 201, 201, 201, 409, 409, 409, 409, 409, 409, 409,
    ])
    const list = await stories('', 'GET', cookie)
    const { stories: results } = await readJson<StoryList>(list)
    expect(results.map((story) => story.slot).sort()).toEqual([1, 2, 3, 4, 5])
    for (const story of results) {
      expect(story.volumeCount).toBe(1)
      expect(story.chapterCount).toBe(1)
    }
  })

  it('rolls back the story and volume if the initial chapter insert fails', async () => {
    const { user, cookie } = await writer()
    await env.DB.prepare(`
      CREATE TRIGGER fail_initial_chapter BEFORE INSERT ON chapters
      WHEN (SELECT s.title FROM stories s JOIN volumes v ON v.story_id = s.id
        WHERE v.id = NEW.volume_id) = 'Rollback fixture'
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END
    `).run()
    try {
      await expectError(await stories('', 'POST', cookie, { title: 'Rollback fixture' }), 503, 'DEPENDENCY_UNAVAILABLE')
      expect(await env.DB.prepare('SELECT count(*) AS total FROM stories WHERE user_id = ?')
        .bind(user.id).first('total')).toBe(0)
      const created = await stories('', 'POST', cookie, {})
      expect(created.status).toBe(201)
      expect((await readStory(created)).slot).toBe(1)
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_initial_chapter').run()
    }
  })

  it('isolates owners for list, open, rename and delete; ignores supplied owner and slot', async () => {
    const a = await writer()
    const b = await writer()
    const response = await stories('', 'POST', a.cookie, { title: 'Private', userId: b.user.id, slot: 5 })
    expect(response.status).toBe(201)
    const story = await readStory(response)
    expect(story.slot).toBe(1)
    const path = `/${story.id}`
    expect(await (await stories('', 'GET', b.cookie)).json()).toEqual({ stories: [], limit: 5 })
    await expectError(await stories(path, 'GET', b.cookie), 404, 'NOT_FOUND')
    await expectError(await stories(path, 'PATCH', b.cookie, { title: 'Other title', coverColor: 'navy' }), 404, 'NOT_FOUND')
    await expectError(await stories(path, 'DELETE', b.cookie), 404, 'NOT_FOUND')
    const detail = await stories(path, 'GET', a.cookie)
    expect(detail.status).toBe(200)
    expect(await readStory(detail)).toMatchObject({ title: 'Private', coverColor: 'stone' })
  })

  it('defaults a pre-migration story to stone in both list and detail', async () => {
    const list = await readJson<StoryList>(await stories('', 'GET', legacyCookie))
    expect(list.stories).toMatchObject([{ id: legacyStoryId, title: 'Existing story', coverColor: 'stone' }])
    const detail = await readStory(await stories(`/${legacyStoryId}`, 'GET', legacyCookie))
    expect(detail).toMatchObject({ id: legacyStoryId, title: 'Existing story', coverColor: 'stone' })
  })

  it('updates cover and title independently or together, and persists only valid palette colors', async () => {
    const { cookie } = await writer()
    const created = await stories('', 'POST', cookie, { title: 'Original title', coverColor: 'plum' })
    expect(created.status).toBe(201)
    const story = await readStory(created)
    expect(story.coverColor).toBe('plum')
    const path = `/${story.id}`

    for (const coverColor of STORY_COVER_COLORS) {
      const colorOnly = await stories(path, 'PATCH', cookie, { coverColor })
      expect(colorOnly.status).toBe(200)
      expect(colorOnly.headers.get('Cache-Control')).toBe(noStore)
      expect(await colorOnly.json()).toMatchObject({ story: { title: story.title, coverColor } })
    }

    const titleOnly = await stories(path, 'PATCH', cookie, { title: 'New title' })
    expect(titleOnly.status).toBe(200)
    expect(await titleOnly.json()).toMatchObject({ story: { title: 'New title', coverColor: 'charcoal' } })
    const both = await stories(path, 'PATCH', cookie, { title: ' Final title ', coverColor: 'ochre' })
    expect(both.status).toBe(200)
    expect(await both.json()).toMatchObject({ story: { title: 'Final title', coverColor: 'ochre' } })

    for (const coverColor of ['purple', 'Teal', '#57534E', '', null, 42, ['forest']]) {
      await expectError(await stories('', 'POST', cookie, { coverColor }), 400, 'VALIDATION')
      await expectError(await stories(path, 'PATCH', cookie, { title: 'Not saved', coverColor }), 400, 'VALIDATION')
    }
    await expectError(await stories(path, 'PATCH', cookie, { title: '', coverColor: 'plum' }), 400, 'VALIDATION')
    await expectError(await stories(path, 'PATCH', cookie, { slot: 2 }), 400, 'VALIDATION')

    const { stories: listed } = await readJson<StoryList>(await stories('', 'GET', cookie))
    expect(listed).toMatchObject([{ id: story.id, title: 'Final title', coverColor: 'ochre' }])
    expect(await readStory(await stories(path, 'GET', cookie)))
      .toMatchObject({ id: story.id, title: 'Final title', coverColor: 'ochre' })
  })

  it('trims titles, rejects invalid values, and sorts the list by last edit', async () => {
    const { cookie } = await writer()
    for (const invalid of [{ title: '' }, { title: null }, { title: 'x'.repeat(201) }, []]) {
      await expectError(await stories('', 'POST', cookie, invalid), 400, 'VALIDATION')
    }
    const first = await readStory(await stories('', 'POST', cookie, { title: '  First  ' }))
    const second = await readStory(await stories('', 'POST', cookie, { title: 'Second' }))
    expect(first.title).toBe('First')
    await env.DB.prepare('UPDATE stories SET updated_at = CASE slot WHEN 1 THEN 1 ELSE 2 END WHERE id IN (?, ?)')
      .bind(first.id, second.id).run()
    const path = `/${first.id}`
    for (const invalid of [{}, { title: 42 }, { title: ' \n ' }, { title: '🪶'.repeat(201) }]) {
      await expectError(await stories(path, 'PATCH', cookie, invalid), 400, 'VALIDATION')
    }
    const before = await stories('', 'GET', cookie)
    expect((await readJson<StoryList>(before)).stories[0].id).toBe(second.id)
    const title = '🪶'.repeat(200)
    const renamed = await stories(path, 'PATCH', cookie, { title: ` ${title} ` })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toEqual({
      story: { id: first.id, slot: 1, title, coverColor: 'stone', createdAt: first.createdAt, updatedAt: expect.any(Number) },
    })
    const after = await stories('', 'GET', cookie)
    expect((await readJson<StoryList>(after)).stories[0]).toMatchObject({ id: first.id, title })
  })

  it('deletes the story and cascades its volumes and chapters', async () => {
    const { cookie } = await writer()
    const story = await readStory(await stories('', 'POST', cookie, {}))
    const path = `/${story.id}`
    const [volume] = story.volumes
    const deleted = await stories(path, 'DELETE', cookie)
    expect(deleted.status).toBe(204)
    expect(deleted.headers.get('Cache-Control')).toBe(noStore)
    expect(await deleted.text()).toBe('')
    await expectError(await stories(path, 'GET', cookie), 404, 'NOT_FOUND')
    await expectError(await stories(path, 'DELETE', cookie), 404, 'NOT_FOUND')
    expect(await env.DB.prepare('SELECT id FROM volumes WHERE story_id = ?').bind(story.id).first()).toBeNull()
    expect(await env.DB.prepare('SELECT id FROM chapters WHERE volume_id = ?').bind(volume.id).first()).toBeNull()
  })

  it('checks exact Origin, JSON media type and the streamed 16 KiB mutation limit', async () => {
    const { cookie } = await writer()
    const url = `${origin}/api/stories`
    const headers = { cookie, origin, 'content-type': 'application/json; charset=utf-8' }
    for (const foreign of ['', 'null', origin + '.example.test', origin + '/']) {
      await expectError(await app.request(url, {
        method: 'POST', headers: { ...headers, origin: foreign }, body: '{}',
      }, env), 403, 'FORBIDDEN_ORIGIN')
    }
    await expectError(await app.request(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'text/plain' }, body: '{}',
    }, env), 400, 'VALIDATION')
    await expectError(await app.request(url, {
      method: 'POST', headers, body: '{',
    }, env), 400, 'VALIDATION')

    const exact = ' '.repeat(16 * 1024 - 2) + '{}'
    const accepted = await app.request(url, { method: 'POST', headers, body: exact }, env)
    expect(accepted.status).toBe(201)
    const story = await readStory(accepted)
    const path = `${url}/${story.id}`
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(exact))
          controller.enqueue(new TextEncoder().encode(' '))
          controller.close()
        },
      })
      const init = { method, headers, body, duplex: 'half' } as const
      await expectError(await app.request(method === 'POST' ? url : path, init, env), 413, 'TOO_LARGE')
    }
    await expectError(await app.request(path, {
      method: 'DELETE', headers: { cookie },
    }, env), 403, 'FORBIDDEN_ORIGIN')
  })
})

describe('private story export', integration, () => {
  function getPage(id: string, cookie?: string, query = '', expectedUser?: string) {
    const headers = new Headers()
    if (cookie) headers.set('cookie', cookie)
    if (expectedUser !== undefined) headers.set('X-Inku-User', expectedUser)
    return app.request(`${origin}/api/stories/${id}/export${query}`, { headers }, env)
  }

  it('checks the persisted session and account precondition and conceals missing or foreign stories on every page', async () => {
    const owner = await writer()
    const other = await writer()
    const story = await readStory(await stories('', 'POST', owner.cookie, { title: 'Private manuscript' }))
    await expectError(await getPage(story.id, undefined, '', owner.user.id), 401, 'UNAUTHENTICATED')
    await expectError(await getPage(story.id, `${owner.cookie}bad`), 401, 'UNAUTHENTICATED')
    await expectError(await getPage(story.id, other.cookie, '?cursor=1:1', owner.user.id), 401, 'UNAUTHENTICATED')
    await expectError(await getPage(story.id, owner.cookie, '?cursor=1:1', other.user.id), 401, 'UNAUTHENTICATED')
    for (const query of ['', '?cursor=1:1']) {
      await expectError(await getPage(story.id, other.cookie, query, other.user.id), 404, 'NOT_FOUND')
      await expectError(await getPage(crypto.randomUUID(), owner.cookie, query), 404, 'NOT_FOUND')
    }
    await expectError(await getPage('bad-id', owner.cookie), 404, 'NOT_FOUND')

    const own = await getPage(story.id, owner.cookie, '?cursor=1:1', owner.user.id)
    expect(own.status).toBe(200)
    expect(own.headers.get('Cache-Control')).toBe(noStore)
    expect(await own.json()).toEqual({ chapters: [], nextCursor: null })

    const empty = await readStory(await stories('', 'POST', owner.cookie, {}))
    await env.DB.prepare('DELETE FROM volumes WHERE story_id = ?').bind(empty.id).run()
    const emptyPage = await getPage(empty.id, owner.cookie)
    expect(emptyPage.status).toBe(200)
    expect(emptyPage.headers.get('Cache-Control')).toBe(noStore)
    expect(await emptyPage.json()).toEqual({ chapters: [], nextCursor: null })
    await expectError(await getPage(empty.id, other.cookie), 404, 'NOT_FOUND')

    expect((await stories(`/${story.id}`, 'DELETE', owner.cookie)).status).toBe(204)
    await expectError(await getPage(story.id, owner.cookie, '?cursor=1:1'), 404, 'NOT_FOUND')
  })

  it('returns only four ordered chapter details at a time, crossing gaps and empty volumes', async () => {
    const { user, cookie } = await writer()
    const story = await readStory(await stories('', 'POST', cookie, { title: 'Private manuscript' }))
    const volumes = new Map([12, 4, 7, 1].map((position) => [position, crypto.randomUUID()]))
    const chapters = [[1, 1], [1, 3], [7, 2], [7, 5], [7, 8], [12, 2], [12, 6], [12, 10]]
      .map(([volumePosition, position], index): StoryExportPage['chapters'][number] => ({
        id: crypto.randomUUID(), storyId: story.id, volumeId: volumes.get(volumePosition)!,
        volumePosition, position, title: `Bab ${index + 1}`, schemaVersion: 1, version: index + 1, updatedAt: 42,
        content: {
          type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Naskah ${index + 1}: Fajar 🪶 界 é` }] }],
        },
      }))
    const db = env.DB
    await db.batch([
      db.prepare('DELETE FROM volumes WHERE story_id = ?').bind(story.id),
      ...Array.from(volumes, ([position, id]) => db.prepare('INSERT INTO volumes VALUES (?, ?, ?, ?, 1, 1)')
        .bind(id, story.id, position, `Private volume ${position}`)),
      ...chapters.slice().reverse().map((chapter) => db.prepare(`
        INSERT INTO chapters VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).bind(chapter.id, chapter.volumeId, chapter.position, chapter.title, JSON.stringify(chapter.content),
        chapter.schemaVersion, chapter.version, chapter.updatedAt)),
    ])

    const first = await getPage(story.id, cookie, '', user.id)
    expect(first.status).toBe(200)
    expect(first.headers.get('Cache-Control')).toBe(noStore)
    const page = await readJson<StoryExportPage>(first)
    expect(page).toEqual({ chapters: chapters.slice(0, 4), nextCursor: '7:5' })
    const second = await getPage(story.id, cookie, `?cursor=${encodeURIComponent(page.nextCursor!)}`, user.id)
    expect(second.status).toBe(200)
    expect(second.headers.get('Cache-Control')).toBe(noStore)
    expect(await second.json()).toEqual({ chapters: chapters.slice(4), nextCursor: null })
    // A keyset boundary needn't be a real chapter. The end of a volume skips to the next nonempty volume.
    expect(await (await getPage(story.id, cookie, '?cursor=7:6')).json())
      .toEqual({ chapters: chapters.slice(4), nextCursor: null })
    expect(await (await getPage(story.id, cookie, '?cursor=7:8')).json())
      .toEqual({ chapters: chapters.slice(5), nextCursor: null })
    expect(await (await getPage(story.id, cookie, `?cursor=${Number.MAX_SAFE_INTEGER}:1`)).json())
      .toEqual({ chapters: [], nextCursor: null })

    for (const path of ['', `/${story.id}`]) {
      const metadata = await (await stories(path, 'GET', cookie)).text()
      expect(metadata).not.toMatch(/"content(?:Json)?"|Naskah|user_id|userId/)
    }
  })

  it('rejects malformed, out-of-range and repeated cursor values', async () => {
    const { cookie } = await writer()
    const story = await readStory(await stories('', 'POST', cookie, {}))
    for (const query of [
      'cursor', 'cursor=', 'cursor=1', 'cursor=:2', 'cursor=1:2:3', 'cursor=0:2', 'cursor=1:0',
      'cursor=-1:2', 'cursor=%2B1:2', 'cursor=01:2', 'cursor=1.0:2', 'cursor=1e0:2',
      'cursor=1:2%20', 'cursor=1:2%0A', 'cursor=1:%FF',
      'cursor=9007199254740992:2', 'cursor=1:9007199254740992', 'cursor=1:2&curs%6fr=1:2',
    ]) {
      await expectError(await getPage(story.id, cookie, `?${query}`), 400, 'VALIDATION')
    }
  })
})

describe('private writing hierarchy', integration, () => {
  async function fixture() {
    const { cookie } = await writer()
    const story = await readStory(await stories('', 'POST', cookie, {}))
    const [volume] = story.volumes
    const [chapter] = volume.chapters
    return {
      cookie, story, volume, chapter, volumesPath: `/stories/${story.id}/volumes`,
      volumePath: `/volumes/${volume.id}`, chapterPath: `/chapters/${chapter.id}`,
      recoveryPath: `/volumes/${volume.id}/chapters/recover`,
    }
  }

  function recoveryBody() {
    return { id: crypto.randomUUID(), title: '  Fajar — Recovery copy  ', schemaVersion: 1, content: DEFAULT_DOC }
  }

  it('requires a session and hides every hierarchy route from another account', async () => {
    const f = await fixture()
    const other = await writer()
    for (const [path, method, body] of [
      [f.volumesPath, 'POST', {}],
      [f.volumePath, 'PATCH', { title: 'Not mine' }],
      [`${f.volumePath}/chapters`, 'POST', {}],
      [f.recoveryPath, 'POST', recoveryBody()],
      [f.chapterPath, 'GET', undefined],
      [f.chapterPath, 'PUT', { version: 1, content: DEFAULT_DOC }],
      [f.chapterPath, 'PUT', { version: 9, content: DEFAULT_DOC }],
    ] as const) {
      await expectError(await api(path, method, undefined, body), 401, 'UNAUTHENTICATED')
      await expectError(await api(path, method, other.cookie, body), 404, 'NOT_FOUND')
    }
    expect(await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))).toEqual(f.story)
  })

  it('rejects editor reads, saves and copies from a stale account even with an otherwise valid session', async () => {
    const f = await fixture()
    const headers = { cookie: f.cookie, origin, 'content-type': 'application/json', 'X-Inku-User': 'previous-user' }
    for (const [path, method, body] of [
      [f.chapterPath, 'GET', undefined],
      [f.chapterPath, 'PUT', { version: 1, content: DEFAULT_DOC }],
      [f.recoveryPath, 'POST', recoveryBody()],
    ] as const) {
      await expectError(await app.request(`${origin}/api${path}`, {
        method, headers, body: JSON.stringify(body),
      }, env), 401, 'UNAUTHENTICATED')
    }
    expect(await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))).toEqual(f.story)
  })

  it('validates origin, ownership, chapter ID, title, schema and prose before creating a recovery copy', async () => {
    const f = await fixture()
    const valid = recoveryBody()
    const url = `${origin}/api${f.recoveryPath}`
    for (const foreign of [undefined, `${origin}.example.test`]) {
      const headers = new Headers({ cookie: f.cookie, 'content-type': 'application/json' })
      if (foreign !== undefined) headers.set('origin', foreign)
      await expectError(await app.request(url, {
        method: 'POST', headers, body: JSON.stringify(valid),
      }, env), 403, 'FORBIDDEN_ORIGIN')
    }
    for (const volumeId of ['invalid', crypto.randomUUID()]) {
      await expectError(await api(`/volumes/${volumeId}/chapters/recover`, 'POST', f.cookie, valid), 404, 'NOT_FOUND')
    }
    for (const body of [
      undefined, [], { ...valid, id: undefined }, { ...valid, id: 'invalid' }, { ...valid, id: 123 },
      { ...valid, title: undefined }, { ...valid, title: ' ' }, { ...valid, title: '🪶'.repeat(201) },
      { ...valid, schemaVersion: undefined }, { ...valid, schemaVersion: 2 }, { ...valid, schemaVersion: '1' },
      { ...valid, content: undefined }, { ...valid, content: { type: 'doc', content: [{ type: 'codeBlock' }] } },
    ]) {
      await expectError(await api(f.recoveryPath, 'POST', f.cookie, body), 400, 'VALIDATION')
    }
    expect(await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))).toEqual(f.story)
  })

  it('enforces UTF-8 chapter and request size limits on recovery copies', async () => {
    const f = await fixture()
    const valid = recoveryBody()
    function withText(text: string) {
      return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
    }
    const available = CHAPTER_MAX_BYTES - measureBytes(JSON.stringify(withText('')))
    const text = '界'.repeat(Math.floor(available / 3)) + 'a'.repeat(available % 3)
    const content = withText(text)
    expect(measureBytes(JSON.stringify(content))).toBe(CHAPTER_MAX_BYTES)
    await expectError(await api(f.recoveryPath, 'POST', f.cookie, { ...valid, content: withText(text + 'a') }),
      413, 'CHAPTER_TOO_LARGE')

    const json = JSON.stringify({ ...valid, content })
    const exact = ' '.repeat(600_000 - measureBytes(json)) + json
    const init = { method: 'POST', headers: { cookie: f.cookie, origin, 'content-type': 'application/json' } }
    const url = `${origin}/api${f.recoveryPath}`
    await expectError(await app.request(url, { ...init, body: exact + ' ' }, env), 413, 'TOO_LARGE')
    expect(await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))).toEqual(f.story)
    expect((await app.request(url, { ...init, body: exact }, env)).status).toBe(201)
  })

  it('stores a full recovery copy without modifying the original or consuming a story slot', async () => {
    const f = await fixture()
    for (let i = 0; i < 4; i++) expect((await stories('', 'POST', f.cookie, {})).status).toBe(201)
    const listBefore = await readJson<StoryList>(await stories('', 'GET', f.cookie))
    const originalContent = {
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Already saved' }] }],
    }
    expect((await api(f.chapterPath, 'PUT', f.cookie, { version: 1, title: 'Original', content: originalContent }))
      .status).toBe(200)
    const original = await readJson<ChapterDetail>(await api(f.chapterPath, 'GET', f.cookie))
    const content = {
      type: 'doc', content: [{
        type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Fajar 🪶', marks: [{ type: 'bold' }] }],
      }],
    }
    const body = { ...recoveryBody(), content }
    const response = await api(f.recoveryPath, 'POST', f.cookie, body)
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe(noStore)
    const result = await readJson<{ chapter: ChapterMetadata }>(response)
    expect(result).toEqual({
      chapter: {
        id: body.id, position: 2, title: body.title.trim(), schemaVersion: 1, version: 1,
        createdAt: expect.any(Number), updatedAt: expect.any(Number),
      },
    })
    const { createdAt, ...chapter } = result.chapter
    expect(chapter.updatedAt).toBe(createdAt)
    expect(await readJson<ChapterDetail>(await api(`/chapters/${body.id}`, 'GET', f.cookie))).toEqual({
      ...chapter, storyId: f.story.id, volumeId: f.volume.id, content,
    })
    expect(await readJson<ChapterDetail>(await api(f.chapterPath, 'GET', f.cookie))).toEqual(original)
    const listAfter = await readJson<StoryList>(await stories('', 'GET', f.cookie))
    expect(listAfter).toEqual({
      ...listBefore,
      stories: listBefore.stories.map((story) => story.id === f.story.id ? { ...story, chapterCount: 2 } : story),
    })
    await expectError(await stories('', 'POST', f.cookie, {}), 409, 'STORY_LIMIT')
  })

  it('replays identical recoveries and does not overwrite or disclose colliding IDs', async () => {
    const f = await fixture()
    const other = await fixture()
    const body = recoveryBody()
    const responses = await Promise.all(Array.from({ length: 3 }, () => api(f.recoveryPath, 'POST', f.cookie, body)))
    expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 201])
    const created = await responses.find((response) => response.status === 201)!.json()
    for (const response of responses.filter((response) => response.status === 200)) {
      expect(await response.json()).toEqual(created)
    }
    const changedContent = { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 } }] }
    for (const invalid of [{ ...body, title: 'Different' }, { ...body, content: changedContent }]) {
      await expectError(await api(f.recoveryPath, 'POST', f.cookie, invalid), 409, 'VERSION_CONFLICT',
        { currentVersion: 1 })
    }
    const copyPath = `/chapters/${body.id}`
    expect(await (await api(copyPath, 'GET', f.cookie)).json())
      .toMatchObject({ title: body.title.trim(), content: body.content, version: 1 })
    expect((await api(copyPath, 'PUT', f.cookie, { version: 1, content: body.content })).status).toBe(200)
    await expectError(await api(f.recoveryPath, 'POST', f.cookie, body), 409, 'VERSION_CONFLICT', { currentVersion: 2 })
    await expectError(await api(f.recoveryPath, 'POST', other.cookie, body), 404, 'NOT_FOUND')
    await expectError(await api(other.recoveryPath, 'POST', other.cookie, body), 404, 'NOT_FOUND')
    expect(await readStory(await stories(`/${other.story.id}`, 'GET', other.cookie))).toEqual(other.story)

    const volume = await readJson<{ volume: VolumeMetadata }>(await api(f.volumesPath, 'POST', f.cookie, {}))
    await expectError(await api(`/volumes/${volume.volume.id}/chapters/recover`, 'POST', f.cookie, body), 404, 'NOT_FOUND')
    const outline = await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))
    expect(outline.volumes.map((row) => row.chapterCount)).toEqual([2, 0])
  })

  it('shares atomic chapter positioning between concurrent recovery copies and regular appends', async () => {
    const f = await fixture()
    await env.DB.prepare('UPDATE chapters SET position = 4 WHERE id = ?').bind(f.chapter.id).run()
    const responses = await Promise.all([
      ...Array.from({ length: 3 }, () => api(f.recoveryPath, 'POST', f.cookie, recoveryBody())),
      api(`${f.volumePath}/chapters`, 'POST', f.cookie, {}),
    ])
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201])
    const outline = await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))
    expect(outline.volumes[0].chapters.map((row) => row.position)).toEqual([4, 5, 6, 7, 8])
  })

  it('appends both levels at MAX(position) + 1, even with gaps and concurrent requests, and renames volumes', async () => {
    const f = await fixture()
    await env.DB.prepare('UPDATE volumes SET position = 4 WHERE id = ?').bind(f.volume.id).run()
    await env.DB.prepare('UPDATE chapters SET position = 4 WHERE id = ?').bind(f.chapter.id).run()
    const createVolumes = await Promise.all(Array.from({ length: 3 }, () => api(f.volumesPath, 'POST', f.cookie, {})))
    const created = await Promise.all(createVolumes.map(async (response) => {
      expect(response.status).toBe(201)
      expect(response.headers.get('Cache-Control')).toBe(noStore)
      return (await readJson<{ volume: VolumeMetadata }>(response)).volume
    }))
    expect(created.map((v) => v.position).sort()).toEqual([5, 6, 7])
    expect(created.every((v) => v.title === `Volume ${v.position}`)).toBe(true)

    const chapterResponses = await Promise.all([{}, { title: '  Pagi  ' }, {}]
      .map((body) => api(`${f.volumePath}/chapters`, 'POST', f.cookie, body)))
    const chapters = await Promise.all(chapterResponses.map(async (response) => {
      expect(response.status).toBe(201)
      expect(response.headers.get('Cache-Control')).toBe(noStore)
      return (await readJson<{ chapter: ChapterMetadata }>(response)).chapter
    }))
    expect(chapters.map((row) => row.position).sort()).toEqual([5, 6, 7])
    expect(chapters.map((row, i) => row.title === (i === 1 ? 'Pagi' : `Chapter ${row.position}`))).toEqual([true, true, true])
    const renamed = await api(f.volumePath, 'PATCH', f.cookie, { title: '  Sebelum fajar ' })
    expect(renamed.status).toBe(200)
    expect(renamed.headers.get('Cache-Control')).toBe(noStore)
    const outline = await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))
    expect(outline).toMatchObject({ volumeCount: 4, chapterCount: 4 })
    expect(outline.volumes.map((row) => row.position)).toEqual([4, 5, 6, 7])
    expect(outline.volumes[0]).toMatchObject({ title: 'Sebelum fajar', chapterCount: 4 })
    expect(outline.volumes[0].chapters.map((row) => row.position)).toEqual([4, 5, 6, 7])
    expect(JSON.stringify(outline)).not.toMatch(/content|user_id/)

    const deleted = await stories(`/${f.story.id}`, 'DELETE', f.cookie)
    expect(deleted.status).toBe(204)
    await expectError(await api(`/chapters/${chapters[1].id}`, 'GET', f.cookie), 404, 'NOT_FOUND')
    expect(await env.DB.prepare('SELECT id FROM volumes WHERE story_id = ?').bind(f.story.id).first()).toBeNull()
  })

  it('lazy-loads parsed chapter JSON and allows exactly one save for a version', async () => {
    const f = await fixture()
    const initial = await api(f.chapterPath, 'GET', f.cookie)
    expect(initial.status).toBe(200)
    expect(initial.headers.get('Cache-Control')).toBe(noStore)
    const { createdAt: _createdAt, ...chapter } = f.chapter
    expect(await initial.json()).toEqual({ ...chapter, storyId: f.story.id, volumeId: f.volume.id, content: DEFAULT_DOC })
    const content = {
      type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Fajar 🪶' }] }],
    }
    const responses = await Promise.all(Array.from({ length: 3 }, () =>
      api(f.chapterPath, 'PUT', f.cookie, { version: 1, schemaVersion: 1, title: '  Sunrise  ', content })))
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409, 409])
    const success = responses.find((r) => r.ok)!
    expect(success.headers.get('Cache-Control')).toBe(noStore)
    const saved = await readJson<ChapterSaved>(success)
    expect(saved).toEqual({ id: f.chapter.id, version: 2, updatedAt: expect.any(Number) })
    for (const response of responses.filter((r) => !r.ok)) {
      await expectError(response, 409, 'VERSION_CONFLICT', { currentVersion: 2 })
    }
    const stored = await readJson<ChapterDetail>(await api(f.chapterPath, 'GET', f.cookie))
    expect(stored).toEqual({ ...chapter, ...saved, title: 'Sunrise', storyId: f.story.id, volumeId: f.volume.id, content })
    const outlined = await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))
    expect(outlined.volumes[0].chapters[0]).toEqual({ ...f.chapter, ...saved, title: 'Sunrise' })
    expect(JSON.stringify(outlined)).not.toContain('Fajar')
  })

  it('enforces separate UTF-8 chapter and streamed request limits at their inclusive boundaries', async () => {
    const f = await fixture()
    function withText(text: string) {
      return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
    }
    const available = CHAPTER_MAX_BYTES - measureBytes(JSON.stringify(withText('')))
    const prose = '界'.repeat(Math.floor(available / 3)) + 'a'.repeat(available % 3)
    const content = withText(prose)
    expect(measureBytes(JSON.stringify(content))).toBe(CHAPTER_MAX_BYTES)
    const tooLarge = { version: 1, content: withText(prose + 'a') }
    await expectError(await api(f.chapterPath, 'PUT', f.cookie, tooLarge), 413, 'CHAPTER_TOO_LARGE')
    expect((await api(f.chapterPath, 'PUT', f.cookie, { version: 1, content })).status).toBe(200)

    const versionTwo = JSON.stringify({ version: 2, content: DEFAULT_DOC })
    const encoder = new TextEncoder()
    const exact = encoder.encode(' '.repeat(600_000 - versionTwo.length) + versionTwo)
    const headers = { cookie: f.cookie, origin, 'content-type': 'application/json' }
    const url = `${origin}/api${f.chapterPath}`
    const over = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(exact); controller.enqueue(encoder.encode(' ')); controller.close() },
    })
    const init = { method: 'PUT', headers, duplex: 'half' } as const
    await expectError(await app.request(url, { ...init, body: over }, env), 413, 'TOO_LARGE')
    const accepted = await app.request(url, { ...init, body: exact }, env)
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toMatchObject({ version: 3 })
    expect(await (await api(f.chapterPath, 'GET', f.cookie)).json()).toMatchObject({ title: 'Chapter 1' })
  })

  it('validates method-specific JSON, titles, schema versions and origin before writing', async () => {
    const f = await fixture()
    for (const [path, method] of [
      [f.volumesPath, 'POST'], [f.volumePath, 'PATCH'], [`${f.volumePath}/chapters`, 'POST'],
    ]) {
      for (const body of [{ title: ' ' }, { title: null }, { title: 'x'.repeat(201) }, [], undefined]) {
        await expectError(await api(path, method, f.cookie, body), 400, 'VALIDATION')
      }
    }
    const existing = { version: 1, content: DEFAULT_DOC }
    for (const invalid of [
      {}, { ...existing, version: 0 }, { ...existing, version: 1.5 },
      { ...existing, schemaVersion: 2 }, { ...existing, schemaVersion: null },
      { ...existing, title: null }, { ...existing, content: { type: 'doc', content: [{ type: 'codeBlock' }] } },
    ]) {
      await expectError(await api(f.chapterPath, 'PUT', f.cookie, invalid), 400, 'VALIDATION')
    }
    const url = `${origin}/api${f.chapterPath}`
    const headers = { cookie: f.cookie, origin, 'content-type': 'application/json' }
    await expectError(await app.request(url, {
      method: 'PUT', headers: { ...headers, origin: origin + '.example.test' }, body: JSON.stringify(existing),
    }, env), 403, 'FORBIDDEN_ORIGIN')
    await expectError(await app.request(url, {
      method: 'PUT', headers: { ...headers, 'content-type': 'text/plain' }, body: JSON.stringify(existing),
    }, env), 400, 'VALIDATION')
    await expectError(await app.request(url, {
      method: 'PUT', headers, body: Uint8Array.of(0xff),
    }, env), 400, 'VALIDATION')
    expect(await (await api(f.chapterPath, 'GET', f.cookie)).json()).toMatchObject({ version: 1 })
  })
})

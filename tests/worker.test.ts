import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { URL } from 'node:url'
import { makeSignature } from 'better-auth/crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import {
  STORY_COVER_COLORS, type ChapterDetail, type ChapterMetadata, type ChapterSaved, type ContinueRequest,
  type StoryDetail, type StoryExportPage, type StoryList, type VolumeMetadata,
} from '../shared/contracts'
import type { DeckDraft, DeckEntry, DeckLink, DeckPage } from '../shared/decks'
import { CHAPTER_MAX_BYTES, DEFAULT_DOC, measureBytes, type ProseDocument } from '../shared/document'
import type { DeckMention, MentionInput, MentionPage } from '../shared/mentions'
import type { ContinuationProvider } from '../worker/ai/continue'
import type { ApiEnv } from '../worker/api'
import { createAuth, type AuthEnv } from '../worker/auth'
import app, { createApp } from '../worker/index'
import { gemmaResult, knowledgeFixture } from './knowledgeFixture'

const origin = 'http://localhost:5173'
const secret = 'test-fixture-only-not-for-deployment'
const noStore = 'private, no-store'
const googleFixture = { method: 'oauth', oauth: { providerId: 'google' } }
let proxy: PlatformProxy<Pick<AuthEnv, 'DB'>>
let fixtureDir: string | undefined
let env: AuthEnv
const legacyStoryId = '00000000-0000-4000-8000-000000000003'
let legacyCookie: string

async function writer(email = `${crypto.randomUUID()}@example.test`, bindings = env) {
  const auth = await createAuth(bindings).$context
  const user = await auth.internalAdapter.createUser({ email, name: 'Test Writer', emailVerified: true }, googleFixture)
  const session = await auth.internalAdapter.createSession(user.id)
  const signedToken = `${session.token}.${await makeSignature(session.token, secret)}`
  return {
    user,
    cookie: `${auth.authCookies.sessionToken.name}=${encodeURIComponent(signedToken)}`,
  }
}

function api(path: string, method = 'GET', cookie?: string, body?: unknown, bindings = env) {
  const origin = new URL(bindings.BETTER_AUTH_URL).origin
  const headers = new Headers({ origin })
  if (cookie) headers.set('cookie', cookie)
  if (body !== undefined) headers.set('content-type', 'application/json')
  return app.request(`${origin}/api${path}`, { method, headers, body: JSON.stringify(body) }, bindings)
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
  // Do not load the app's Wrangler config, which includes AI and can pick up .dev.vars.
  fixtureDir = await mkdtemp(join(tmpdir(), 'inku-worker-fixture-'))
  const configPath = join(fixtureDir, 'wrangler.json')
  await writeFile(configPath, JSON.stringify({
    name: 'inku-worker-fixture',
    compatibility_date: '2026-12-10',
    d1_databases: [{ binding: 'DB', database_name: 'inku-fixture', database_id: crypto.randomUUID() }],
  }))
  proxy = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] })
  env = { DB: proxy.env.DB, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret }
  for (const file of [
    '0001_auth.sql', '0002_writing.sql', '0003_story_cover.sql', '0004_story_decks.sql', '0005_deck_mentions.sql',
    // Disposable local fixture only: M20-23 migrations stay unapplied remotely
    // until separate approval; they are never part of a deploy step here.
    '0006_chapter_summaries.sql', '0007_volume_summaries.sql', '0008_chapter_versions.sql',
  ]) {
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
}, 60_000)

afterAll(async () => {
  try {
    await proxy?.dispose()
  } finally {
    if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true })
  }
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

it('requires both Google bindings to configure sign-in', async () => {
  const partialEnv = { ...env, GOOGLE_CLIENT_ID: 'test-client' }
  const config = await app.request('/api/auth-config', undefined, partialEnv)
  expect(await config.json()).toEqual({ googleConfigured: false })
  expect(config.headers.get('Cache-Control')).toBe(noStore)

  const configured = { ...partialEnv, GOOGLE_CLIENT_SECRET: 'test-client-secret' }
  const enabled = await app.request('/api/auth-config', undefined, configured)
  expect(await enabled.json()).toEqual({ googleConfigured: true })
})

const production = 'https://inku.mavetro.tech'

it.each([
  { appOrigin: origin, otherOrigin: production, secure: false },
  { appOrigin: production, otherOrigin: origin, secure: true },
])('starts Google OAuth only with local return URLs at $appOrigin', async ({ appOrigin, otherOrigin, secure }) => {
  const configured = {
    ...env, BETTER_AUTH_URL: appOrigin, GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret',
  }
  const storyPath = '/stories/00000000-0000-4000-8000-000000000003?chapter=00000000-0000-4000-8000-000000000004'
  const start = (callbackURL: string) => api('/auth/sign-in/social', 'POST', undefined, {
    provider: 'google', callbackURL,
  }, configured)

  const begin = await start(storyPath)
  expect(begin.status).toBe(200)
  expect(begin.headers.get('Cache-Control')).toBe(noStore)
  const authorize = new URL((await readJson<{ url: string }>(begin)).url)
  expect(authorize.origin).toBe('https://accounts.google.com')
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${appOrigin}/api/auth/callback/google`)
  expect(authorize.searchParams.get('access_type')).toBe('online')
  const cookie = begin.headers.get('Set-Cookie') ?? ''
  expect(cookie).toMatch(/HttpOnly/i)
  expect(cookie).toMatch(/SameSite=Lax/i)
  expect(/;\s*Secure\b/i.test(cookie)).toBe(secure)

  const rejected = await start(`${otherOrigin}${storyPath}`)
  expect(rejected.status).toBe(403)
  expect(await rejected.json()).toMatchObject({ code: 'INVALID_CALLBACK_URL' })
  expect(rejected.headers.has('Set-Cookie')).toBe(false)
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

describe('story decks', integration, () => {
  const character: DeckDraft = {
    kind: 'character', name: 'Mara', summary: 'A cartographer', details: { motivations: 'Find the coast' },
  }
  const item: DeckDraft = { kind: 'item', name: 'Compass', summary: '', details: { properties: 'Brass' } }
  const location: DeckDraft = { kind: 'location', name: 'Harbor', summary: '', details: { connections: 'Northern road' } }

  async function newStory(cookie: string) {
    const response = await stories('', 'POST', cookie, {})
    expect(response.status).toBe(201)
    return readStory(response)
  }

  async function fixture() {
    const owner = await writer()
    const story = await newStory(owner.cookie)
    const base = `/stories/${story.id}/deck`
    return {
      ...owner, story, base,
      request: (path = '', method = 'GET', body?: unknown) => api(base + path, method, owner.cookie, body),
    }
  }

  async function createEntry(f: Awaited<ReturnType<typeof fixture>>, body = character) {
    const response = await f.request('', 'POST', body)
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe(noStore)
    return (await readJson<{ entry: DeckEntry }>(response)).entry
  }

  describe('deck mentions', () => {
    const plain = (text: string): ProseDocument => ({
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    })

    async function mentionFixture(content = plain('Mara waited by the harbor as the tide came in.')) {
      const f = await fixture()
      const entry = await createEntry(f)
      const [volume] = f.story.volumes
      const [chapter] = volume.chapters
      const saved = await api(`/chapters/${chapter.id}`, 'PUT', f.cookie, { version: chapter.version, content })
      expect(saved.status).toBe(200)
      const { version } = await readJson<ChapterSaved>(saved)
      const input: MentionInput = {
        volumeId: volume.id, chapterId: chapter.id, chapterVersion: version,
        startBlock: 0, startOffset: 0, endBlock: 0, endOffset: 4,
      }
      const suffix = `/${entry.id}/mentions`
      return { ...f, entry, volume, chapter, input, suffix, path: f.base + suffix }
    }

    async function createMention(f: Awaited<ReturnType<typeof mentionFixture>>, input = f.input) {
      const response = await f.request(f.suffix, 'POST', input)
      expect(response.status).toBe(201)
      expect(response.headers.get('Cache-Control')).toBe(noStore)
      return (await readJson<{ mention: DeckMention }>(response)).mention
    }

    it('captures a saved multi-block quote, deduplicates replays, and marks the original quote stale after edits', async () => {
      const f = await mentionFixture({
        type: 'doc', content: [{
          type: 'paragraph', content: [
            { type: 'text', text: 'Before 🪶Mara', marks: [{ type: 'bold' }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'waited.', marks: [{ type: 'italic' }] },
          ],
        }, {
          type: 'paragraph', content: [{ type: 'text', text: 'The tide came in.' }],
        }],
      })
      const input = { ...f.input, startOffset: 7, endBlock: 1, endOffset: 8 }
      for (const invalid of [{ ...input, quote: 'Forged' }, { ...input, startOffset: 8 }, { ...input, endOffset: 100 }]) {
        await expectError(await f.request(f.suffix, 'POST', invalid), 400, 'VALIDATION')
      }
      const responses = await Promise.all([f.request(f.suffix, 'POST', input), f.request(f.suffix, 'POST', input)])
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 201])
      const { mention } = await readJson<{ mention: DeckMention }>(responses[0])
      expect(mention).toEqual({
        ...input, id: expect.any(String), entryId: f.entry.id, quote: '🪶Mara\nwaited.\nThe tide',
        volumeTitle: f.volume.title, chapterTitle: f.chapter.title, stale: false, createdAt: expect.any(Number),
      })
      expect(await responses[1].json()).toEqual({ mention })
      expect(await (await f.request(f.suffix)).json()).toEqual({ mentions: [mention], nextCursor: null })

      const saved = await api(`/chapters/${f.chapter.id}`, 'PUT', f.cookie, {
        version: input.chapterVersion, content: plain('Revised passage.'), title: 'Revised chapter',
      })
      expect(saved.status).toBe(200)
      await expectError(await f.request(f.suffix, 'POST', input), 409, 'VERSION_CONFLICT', {
        currentVersion: input.chapterVersion + 1,
      })
      expect(await (await f.request(f.suffix)).json()).toEqual({
        mentions: [{ ...mention, stale: true, chapterTitle: 'Revised chapter' }], nextCursor: null,
      })
    })

    it('requires session and expected user, enforces mutation origin, and hides foreign or missing hierarchy', async () => {
      const f = await mentionFixture()
      const foreign = await mentionFixture()
      const mention = await createMention(f)
      const otherStory = await newStory(f.cookie)
      const [otherVolume] = otherStory.volumes
      const [otherChapter] = otherVolume.chapters
      const methods = [
        ['GET', '', undefined],
        ['POST', '', f.input],
        ['DELETE', `/${mention.id}`, undefined],
      ] as const
      for (const [method, path, body] of methods) {
        await expectError(await api(f.path + path, method, undefined, body), 401, 'UNAUTHENTICATED')
        await expectError(await api(f.path + path, method, foreign.cookie, body), 404, 'NOT_FOUND')
        const headers = { origin, cookie: f.cookie, 'content-type': 'application/json', 'X-Inku-User': foreign.user.id }
        await expectError(await app.request(`${origin}/api${f.path}${path}`, {
          method, headers, body: JSON.stringify(body),
        }, env), 401, 'UNAUTHENTICATED')
        if (method !== 'GET') {
          await expectError(await app.request(`${origin}/api${f.path}${path}`, {
            method, headers: { ...headers, origin: 'https://foreign.example', 'X-Inku-User': f.user.id },
            body: JSON.stringify(body),
          }, env), 403, 'FORBIDDEN_ORIGIN')
        }
      }
      for (const entryId of [crypto.randomUUID(), foreign.entry.id]) {
        const path = `/${entryId}/mentions`
        await expectError(await f.request(path), 404, 'NOT_FOUND')
        await expectError(await f.request(path, 'POST', f.input), 404, 'NOT_FOUND')
      }
      await expectError(await api(`/stories/${otherStory.id}/deck${f.suffix}`, 'GET', f.cookie), 404, 'NOT_FOUND')
      const secondVolume = await api(`/stories/${f.story.id}/volumes`, 'POST', f.cookie, {})
      expect(secondVolume.status).toBe(201)
      const { volume } = await readJson<{ volume: VolumeMetadata }>(secondVolume)
      for (const input of [
        { ...f.input, volumeId: crypto.randomUUID() },
        { ...f.input, chapterId: crypto.randomUUID() },
        foreign.input,
        { ...f.input, volumeId: otherVolume.id, chapterId: otherChapter.id },
        { ...f.input, volumeId: volume.id }, // Same story, wrong volume for the chapter.
      ]) {
        await expectError(await f.request(f.suffix, 'POST', input), 404, 'NOT_FOUND')
      }
    })

    it('paginates in ID order using the last returned mention, not the lookahead', async () => {
      const f = await mentionFixture()
      const mentions: DeckMention[] = []
      for (let offset = 1; offset <= 25; offset++) {
        mentions.push(await createMention(f, { ...f.input, endOffset: offset }))
      }
      mentions.sort((a, b) => a.id < b.id ? -1 : 1)
      for (const query of ['after=', 'after=bad', `after=${mentions[0].id}&after=${mentions[1].id}`]) {
        await expectError(await f.request(`${f.suffix}?${query}`), 400, 'VALIDATION')
      }
      const first = await f.request(f.suffix)
      expect(first.status).toBe(200)
      const page = await readJson<MentionPage>(first)
      expect(page).toEqual({ mentions: mentions.slice(0, 24), nextCursor: mentions[23].id })
      const tail = await f.request(`${f.suffix}?after=${page.nextCursor}`)
      expect(tail.status).toBe(200)
      expect(await tail.json()).toEqual({ mentions: mentions.slice(24), nextCursor: null })
    })

    it('unlinks without modifying the chapter and cascades on entry, chapter, and story deletion', async () => {
      const f = await mentionFixture()
      const mention = await createMention(f)
      const chapterPath = `/chapters/${f.chapter.id}`
      const readChapter = async () => (await api(chapterPath, 'GET', f.cookie)).json()
      const before = await readChapter()
      const otherEntry = await createEntry(f, item)
      await expectError(await f.request(`/${otherEntry.id}/mentions/${mention.id}`, 'DELETE'), 404, 'NOT_FOUND')
      const unlinkPath = `${f.suffix}/${mention.id}`
      await expectError(await f.request(unlinkPath, 'DELETE', {}), 400, 'VALIDATION')
      expect((await f.request(unlinkPath, 'DELETE')).status).toBe(204)
      await expectError(await f.request(unlinkPath, 'DELETE'), 404, 'NOT_FOUND')
      expect(await (await f.request(f.suffix)).json()).toEqual({ mentions: [], nextCursor: null })
      expect(await readChapter()).toEqual(before)

      const count = () => env.DB.prepare('SELECT count(*) AS total FROM deck_mentions WHERE story_id = ?')
        .bind(f.story.id).first<number>('total')
      await createMention(f)
      const other = { ...f, suffix: `/${otherEntry.id}/mentions` }
      await createMention(other)
      expect(await count()).toBe(2)
      expect((await f.request(`/${f.entry.id}`, 'DELETE', { version: f.entry.version })).status).toBe(204)
      expect(await count()).toBe(1)

      // Chapter deletion is not exposed by the writing API; exercise the D1 cascade directly.
      await env.DB.prepare('DELETE FROM chapters WHERE id = ?').bind(f.chapter.id).run()
      expect(await count()).toBe(0)
      const created = await api(`/volumes/${f.volume.id}/chapters`, 'POST', f.cookie, {})
      expect(created.status).toBe(201)
      const { chapter } = await readJson<{ chapter: ChapterMetadata }>(created)
      const saved = await api(`/chapters/${chapter.id}`, 'PUT', f.cookie, { version: chapter.version, content: plain('Mara') })
      expect(saved.status).toBe(200)
      await createMention(other, { ...f.input, chapterId: chapter.id, chapterVersion: chapter.version + 1 })
      expect(await count()).toBe(1)
      expect((await stories(`/${f.story.id}`, 'DELETE', f.cookie)).status).toBe(204)
      expect(await count()).toBe(0)
    })
  })

  it('creates, reads, updates and deletes a versioned entry without changing the writing API', async () => {
    const f = await fixture()
    const entry = await createEntry(f)
    const path = `/${entry.id}`
    expect(entry).toEqual({
      ...character, id: expect.any(String), storyId: f.story.id, version: 1,
      createdAt: expect.any(Number), updatedAt: expect.any(Number),
    })
    expect(await (await f.request(path)).json()).toEqual({ entry })
    expect(await (await f.request('?kind=character')).json()).toEqual({ entries: [entry], nextCursor: null })
    const changes = { ...character, name: 'Mara Vale', details: { appearance: 'Red coat' } }
    const saved = await f.request(path, 'PUT', { ...changes, version: 1 })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({
      entry: { ...entry, ...changes, version: 2, updatedAt: expect.any(Number) },
    })
    expect((await f.request(path, 'DELETE', { version: 2 })).status).toBe(204)
    await expectError(await f.request(path), 404, 'NOT_FOUND')
    expect(await (await f.request('?kind=character')).json()).toEqual({ entries: [], nextCursor: null })

    expect(await readStory(await stories(`/${f.story.id}`, 'GET', f.cookie))).toEqual(f.story)
    expect((await readStory(await stories(`/${legacyStoryId}`, 'GET', legacyCookie))).title).toBe('Existing story')
    expect(await (await api(`/stories/${legacyStoryId}/deck?kind=character`, 'GET', legacyCookie)).json())
      .toEqual({ entries: [], nextCursor: null })
  })

  it('applies origin, session, expected-user and parent ownership checks', async () => {
    const f = await fixture()
    const other = await writer()
    const entry = await createEntry(f)
    const target = await createEntry(f, item)
    const entryPath = `/${entry.id}`
    const anotherStory = await newStory(f.cookie)
    const routes = [
      ['GET', '?kind=character', undefined], ['GET', entryPath, undefined], ['POST', '', character],
      ['PUT', entryPath, { ...character, version: 1 }], ['DELETE', entryPath, { version: 1 }],
      ['GET', `${entryPath}/links`, undefined], ['POST', `${entryPath}/links`, { targetId: target.id, label: 'Owns' }],
      ['DELETE', `${entryPath}/links/${crypto.randomUUID()}`, undefined],
    ] as const
    for (const [method, path, body] of routes) {
      await expectError(await api(f.base + path, method, undefined, body), 401, 'UNAUTHENTICATED')
      await expectError(await api(f.base + path, method, other.cookie, body), 404, 'NOT_FOUND')
      const headers = { cookie: f.cookie, origin, 'content-type': 'application/json', 'X-Inku-User': other.user.id }
      await expectError(await app.request(`${origin}/api${f.base}${path}`, {
        method, headers, body: JSON.stringify(body),
      }, env), 401, 'UNAUTHENTICATED')
      if (method !== 'GET') {
        await expectError(await app.request(`${origin}/api${f.base}${path}`, {
          method, headers: { ...headers, origin: 'https://foreign.example', 'X-Inku-User': f.user.id },
          body: JSON.stringify(body),
        }, env), 403, 'FORBIDDEN_ORIGIN')
      }
    }
    for (const [method, path, body] of routes.filter(([, path]) => path.startsWith(entryPath))) {
      await expectError(await api(`/stories/${anotherStory.id}/deck${path}`, method, f.cookie, body), 404, 'NOT_FOUND')
    }
  })

  it('rejects invalid bodies, wrong-kind details and changes to kind', async () => {
    const f = await fixture()
    const entry = await createEntry(f)
    for (const body of [
      null, [], {}, { ...character, version: 1 }, { ...character, kind: 'unknown' },
      { ...character, name: '  ' }, { ...character, summary: 1 }, { ...character, details: [] },
      { ...character, details: { aliases: ['Mara'] } }, { ...character, details: { properties: 'Brass' } },
      { ...item, details: { connections: '' } }, { ...location, details: { unknown: '' } },
    ]) {
      await expectError(await f.request('', 'POST', body), 400, 'VALIDATION')
    }
    await expectError(await app.request(`${origin}/api${f.base}`, {
      method: 'POST', headers: { cookie: f.cookie, origin, 'content-type': 'application/json' }, body: '{',
    }, env), 400, 'VALIDATION')
    const path = `/${entry.id}`
    for (const body of [{ ...item, version: 1 }, { ...character, version: 0 }, character]) {
      await expectError(await f.request(path, 'PUT', body), 400, 'VALIDATION')
    }
    await expectError(await f.request(path, 'DELETE', { version: '1' }), 400, 'VALIDATION')
    expect(await (await f.request(path)).json()).toEqual({ entry })
  })

  it('allows only one concurrent write at a version and will not delete with a stale version', async () => {
    const f = await fixture()
    const entry = await createEntry(f)
    const path = `/${entry.id}`
    const responses = await Promise.all(['First', 'Second'].map((name) =>
      f.request(path, 'PUT', { ...character, name, version: 1 })))
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
    const winner = await readJson<{ entry: DeckEntry }>(responses.find(({ status }) => status === 200)!)
    expect(winner.entry.version).toBe(2)
    expect(await (await f.request(path)).json()).toEqual(winner)
    await expectError(responses.find(({ status }) => status === 409)!, 409, 'VERSION_CONFLICT', { currentVersion: 2 })
    await expectError(await f.request(path, 'DELETE', { version: 1 }), 409, 'VERSION_CONFLICT', { currentVersion: 2 })
    expect(await (await f.request(path)).json()).toEqual(winner)

    const races = await Promise.all([
      f.request(path, 'PUT', { ...character, version: 2 }),
      f.request(path, 'DELETE', { version: 2 }),
    ])
    // If DELETE serializes first, the PUT can see an absent row instead of a stale version.
    if (races[0].status === 200) {
      expect(races[1].status).toBe(409)
      expect((await readJson<{ entry: DeckEntry }>(await f.request(path))).entry.version).toBe(3)
    } else {
      expect([404, 409]).toContain(races[0].status)
      expect(races[1].status).toBe(204)
      await expectError(await f.request(path), 404, 'NOT_FOUND')
    }
  })

  it('pages one kind in ID order without dropping or repeating the lookahead entry', async () => {
    const f = await fixture()
    const ids: string[] = []
    for (let i = 0; i < 25; i++) {
      ids.push((await createEntry(f, { ...character, name: `Character ${i}` })).id)
    }
    ids.sort()
    const prop = await createEntry(f, item)
    for (const query of ['', '?kind=other', '?kind=character&after=bad']) {
      await expectError(await f.request(query), 400, 'VALIDATION')
    }
    const first = await readJson<DeckPage>(await f.request('?kind=character'))
    expect(first.entries.map(({ id }) => id)).toEqual(ids.slice(0, 24))
    expect(first.nextCursor).toBe(ids[23])
    const last = await readJson<DeckPage>(
      await f.request(`?kind=character&after=${first.nextCursor}`),
    )
    expect(last.entries.map(({ id }) => id)).toEqual(ids.slice(24))
    expect(last.nextCursor).toBeNull()
    const props = await readJson<DeckPage>(await f.request('?kind=item'))
    expect(props).toEqual({ entries: [prop], nextCursor: null })
  })

  it('lists links from both ends, resolves current names, and removes links on delete', async () => {
    const f = await fixture()
    const source = await createEntry(f)
    const target = await createEntry(f, item)
    const third = await createEntry(f, location)
    const sourcePath = `/${source.id}/links`
    const targetPath = `/${target.id}/links`
    const body = { targetId: target.id, label: 'Carries' }
    const created = await f.request(sourcePath, 'POST', body)
    expect(created.status).toBe(201)
    const { link } = await readJson<{ link: DeckLink }>(created)
    expect(link).toEqual({
      id: expect.any(String), sourceId: source.id, targetId: target.id, label: body.label,
      otherName: target.name, otherKind: target.kind,
    })
    const replay = await f.request(sourcePath, 'POST', body)
    expect([200, 201]).toContain(replay.status)
    expect(await replay.json()).toEqual({ link })
    expect(await (await f.request(sourcePath)).json()).toEqual({ links: [link], nextCursor: null })
    expect(await (await f.request(targetPath)).json()).toEqual({
      links: [{ ...link, otherName: source.name, otherKind: source.kind }], nextCursor: null,
    })
    expect((await f.request(`/${target.id}`, 'PUT', { ...item, name: 'Old compass', version: 1 })).status).toBe(200)
    expect(await (await f.request(sourcePath)).json()).toEqual({
      links: [{ ...link, otherName: 'Old compass' }], nextCursor: null,
    })
    await expectError(await f.request(`/${third.id}/links/${link.id}`, 'DELETE'), 404, 'NOT_FOUND')
    expect((await f.request(`${targetPath}/${link.id}`, 'DELETE')).status).toBe(204)
    for (const path of [sourcePath, targetPath]) {
      expect(await (await f.request(path)).json()).toEqual({ links: [], nextCursor: null })
    }

    const counts = async () => Promise.all(['deck_entries', 'deck_links'].map((table) =>
      env.DB.prepare(`SELECT count(*) AS total FROM ${table} WHERE story_id = ?`).bind(f.story.id).first<number>('total')))
    expect((await f.request(sourcePath, 'POST', body)).status).toBe(201)
    expect(await counts()).toEqual([3, 1])
    expect((await f.request(`/${target.id}`, 'DELETE', { version: 2 })).status).toBe(204)
    expect(await counts()).toEqual([2, 0])
    expect((await f.request(sourcePath, 'POST', { ...body, targetId: third.id })).status).toBe(201)
    expect(await counts()).toEqual([2, 1])
    expect((await stories(`/${f.story.id}`, 'DELETE', f.cookie)).status).toBe(204)
    expect(await counts()).toEqual([0, 0])
  })

  it('pages interleaved incoming and outgoing links with one exclusive cursor', async () => {
    const f = await fixture()
    const center = await createEntry(f)
    const neighbor = await createEntry(f, item)
    const path = `/${center.id}/links`
    const prefix = crypto.randomUUID().slice(0, -4)
    // Deterministic IDs make incoming and outgoing rows alternate in the merged index order.
    const expected: DeckLink[] = Array.from({ length: 27 }, (_, index) => ({
      id: prefix + index.toString(16).padStart(4, '0'),
      sourceId: index % 2 ? neighbor.id : center.id,
      targetId: index % 2 ? center.id : neighbor.id,
      label: `Link ${index}`,
      otherName: neighbor.name,
      otherKind: neighbor.kind,
    }))
    const insert = env.DB.prepare(`
      INSERT INTO deck_links (id, story_id, source_id, target_id, label, created_at)
      VALUES (?, ?, ?, ?, ?, 1)
    `)
    await env.DB.batch([...expected].reverse().map(({ id, sourceId, targetId, label }) =>
      insert.bind(id, f.story.id, sourceId, targetId, label)))

    for (const query of ['after=', 'after=not-a-uuid', `after=${expected[0].id}&after=${expected[1].id}`]) {
      await expectError(await f.request(`${path}?${query}`), 400, 'VALIDATION')
    }
    const first = await f.request(path)
    expect(first.status).toBe(200)
    const page = await readJson<{ links: DeckLink[]; nextCursor: string | null }>(first)
    expect(page).toEqual({ links: expected.slice(0, 24), nextCursor: expected[23].id })
    const last = await f.request(`${path}?after=${page.nextCursor}`)
    expect(last.status).toBe(200)
    expect(await last.json()).toEqual({ links: expected.slice(24), nextCursor: null })
  })

  it('rejects self-links and does not disclose missing or out-of-scope link targets', async () => {
    const f = await fixture()
    const foreign = await fixture()
    const sameOwnerStory = await newStory(f.cookie)
    const source = await createEntry(f)
    const foreignTarget = await createEntry(foreign, item)
    const response = await api(`/stories/${sameOwnerStory.id}/deck`, 'POST', f.cookie, item)
    expect(response.status).toBe(201)
    const sameOwnerTarget = (await readJson<{ entry: DeckEntry }>(response)).entry
    const path = `/${source.id}/links`
    await expectError(await f.request(path, 'POST', { targetId: source.id, label: 'Self' }), 400, 'VALIDATION')
    await expectError(await f.request(path, 'POST', { targetId: source.id, label: 123 }), 400, 'VALIDATION')
    for (const targetId of [crypto.randomUUID(), foreignTarget.id, sameOwnerTarget.id]) {
      await expectError(await f.request(path, 'POST', { targetId, label: 'Carries' }), 404, 'NOT_FOUND')
    }
    expect(await (await f.request(path)).json()).toEqual({ links: [], nextCursor: null })
  })
})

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

describe('continuation', integration, () => {
  type App = ReturnType<typeof createApp>
  const url = `${origin}/api/ai/continue`
  const suggestion = { observation: 'Token itu bisa muncul lagi.', prose: 'Rara meraih saku mantelnya.', passageId: 'p1' }

  function prose(...blocks: string[]): ProseDocument {
    return {
      type: 'doc',
      content: blocks.map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })),
    }
  }

  async function fixture(content?: ProseDocument, bindings = env) {
    const { user, cookie } = await writer(undefined, bindings)
    const saved = await readStory(await api('/stories', 'POST', cookie, {}, bindings))
    const [volume] = saved.volumes
    const [chapter] = volume.chapters
    const body: ContinueRequest = {
      storyId: saved.id, volumeId: volume.id, chapterId: chapter.id, chapterVersion: chapter.version,
      cursor: { block: 0, offset: 0 }, language: 'id',
    }
    if (content) {
      expect((await api(`/chapters/${chapter.id}`, 'PUT', cookie, { version: chapter.version, content }, bindings)).status).toBe(200)
      body.chapterVersion++
    }
    return { body, cookie, user }
  }

  function post(target: App, body: unknown, cookie?: string, extra?: HeadersInit, bindings: ApiEnv['Bindings'] = env) {
    const origin = new URL(bindings.BETTER_AUTH_URL).origin
    const headers = new Headers({ origin, 'content-type': 'application/json' })
    if (cookie) headers.set('cookie', cookie)
    new Headers(extra).forEach((value, key) => headers.set(key, value))
    return target.request(`${origin}/api/ai/continue`, { method: 'POST', headers, body: JSON.stringify(body) }, bindings)
  }

  function volume(storyId: string, position: number, id = crypto.randomUUID()) {
    return {
      id, statement: env.DB.prepare('INSERT INTO volumes VALUES (?, ?, ?, ?, 1, 1)')
        .bind(id, storyId, position, 'Volume fixture'),
    }
  }

  function chapter(volumeId: string, position: number, content: unknown, version = 1, schemaVersion = 1) {
    const id = crypto.randomUUID()
    return {
      id, statement: env.DB.prepare('INSERT INTO chapters VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)')
        .bind(id, volumeId, position, 'Chapter fixture', JSON.stringify(content), schemaVersion, version),
    }
  }

  it('protects the default route and does not let headers or queries enable it', async () => {
    const f = await fixture()
    await expectError(await post(app, f.body), 401, 'UNAUTHENTICATED')
    await expectError(await post(app, f.body, f.cookie, { Origin: 'null' }), 403, 'FORBIDDEN_ORIGIN')
    await expectError(await post(app, f.body, f.cookie, { 'X-Inku-User': f.user.id }), 503, 'DEPENDENCY_UNAVAILABLE')
    await expectError(await app.request(`${url}?fixture=1`, {
      method: 'POST', headers: {
        origin, cookie: f.cookie, 'X-Inku-Fixture': 'true', 'AI-Enabled': 'true', 'content-type': 'application/json',
      },
      body: JSON.stringify(f.body),
    }, { ...env, AI_FIXTURE: 'true' }), 503, 'DEPENDENCY_UNAVAILABLE')
  })

  it('requires exact Origin and a persisted session, hides mismatched hierarchies, and checks the account precondition', async () => {
    const f = await fixture()
    const other = await fixture()
    const anotherOwnedStory = await readStory(await stories('', 'POST', f.cookie, {}))
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const target = createApp(provider)

    for (const badOrigin of ['null', 'http://127.0.0.1:5173', `${origin}.example.test`, `${origin}/`]) {
      await expectError(await post(target, f.body, f.cookie, { Origin: badOrigin }), 403, 'FORBIDDEN_ORIGIN')
    }
    await expectError(await target.request(url, {
      method: 'POST', headers: { cookie: f.cookie, 'content-type': 'application/json' }, body: JSON.stringify(f.body),
    }, env), 403, 'FORBIDDEN_ORIGIN')
    await expectError(await post(target, f.body, undefined, { 'X-Inku-User': f.user.id }), 401, 'UNAUTHENTICATED')
    await expectError(await post(target, f.body, `${f.cookie}broken`), 401, 'UNAUTHENTICATED')
    await expectError(await post(target, f.body, other.cookie, { 'X-Inku-User': f.user.id }), 401, 'UNAUTHENTICATED')
    await expectError(await post(target, f.body, other.cookie, { 'X-Inku-User': other.user.id }), 404, 'NOT_FOUND')

    for (const body of [
      { ...f.body, storyId: anotherOwnedStory.id },
      { ...f.body, volumeId: anotherOwnedStory.volumes[0].id },
      { ...f.body, chapterId: anotherOwnedStory.volumes[0].chapters[0].id },
      { ...f.body, chapterId: other.body.chapterId },
      { ...f.body, chapterId: crypto.randomUUID() },
      { ...f.body, storyId: crypto.randomUUID() },
    ]) {
      await expectError(await post(target, body, f.cookie), 404, 'NOT_FOUND')
    }
    expect(provider).not.toHaveBeenCalled()
  })

  it('rejects extra or malformed input, invalid UTF-16 cursors, and bodies over 16 KiB', async () => {
    const f = await fixture(prose('Embun 🪶.'))
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const target = createApp(provider)
    const { body } = f
    for (const invalid of [
      null, [], {}, { ...body, text: 'Client manuscript' }, { ...body, history: [] },
      { ...body, storyId: 'bad' }, { ...body, volumeId: 1 }, { ...body, chapterId: null },
      { ...body, chapterVersion: 0 }, { ...body, chapterVersion: 1.5 }, { ...body, chapterVersion: 2 ** 53 },
      { ...body, language: 'fr' }, { ...body, cursor: null }, { ...body, cursor: { ...body.cursor, text: 'extra' } },
      { ...body, cursor: { block: -1, offset: 0 } }, { ...body, cursor: { block: 0, offset: '1' } },
      { ...body, cursor: { block: 1, offset: 0 } }, { ...body, cursor: { block: 0, offset: 10 } },
      { ...body, cursor: { block: 0, offset: 7 } }, // Inside the feather surrogate pair.
    ]) {
      await expectError(await post(target, invalid, f.cookie), 400, 'VALIDATION')
    }
    await expectError(await post(target, body, f.cookie, { 'content-type': 'text/plain' }), 400, 'VALIDATION')
    const headers = { origin, cookie: f.cookie, 'content-type': 'application/json' }
    for (const invalid of ['{', Uint8Array.of(0xff)]) {
      await expectError(await target.request(url, { method: 'POST', headers, body: invalid }, env), 400, 'VALIDATION')
    }
    const json = JSON.stringify(body)
    const exact = ' '.repeat(16 * 1024 - measureBytes(json)) + json
    const encoder = new TextEncoder()
    const over = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(encoder.encode(exact)); controller.enqueue(Uint8Array.of(32)); controller.close() },
    })
    const init = { method: 'POST', headers, duplex: 'half' } as const
    await expectError(await target.request(url, { ...init, body: over }, env), 413, 'TOO_LARGE')
    expect((await target.request(url, { ...init, body: exact }, env)).status).toBe(200)
    expect(provider).not.toHaveBeenCalled()
  })

  it('passes only saved excerpts in story order, and reconstructs an exact callback across gapped volumes', async () => {
    const prefix = 'Rara menepi.'
    const f = await fixture(prose(`${prefix} Rahasia setelah kursor.`, 'Blok mendatang'))
    const { DB } = env
    const openingVolume = volume(f.body.storyId, 2)
    const previousVolume = volume(f.body.storyId, 9)
    const emptyVolume = volume(f.body.storyId, 11)
    const futureVolume = volume(f.body.storyId, 22)
    const openingText = 'Kabut menyelimuti dermaga.'
    const opening = chapter(openingVolume.id, 4, prose(openingText), 3)
    const quote = 'Token feri 🪶\ntersimpan di sepatu.'
    const previous = chapter(previousVolume.id, 6, {
      type: 'doc', content: [
        { type: 'paragraph' },
        { type: 'heading', attrs: { level: 2 }, content: [
          { type: 'text', text: 'Token feri 🪶', marks: [{ type: 'italic' }] },
          { type: 'hardBreak' }, { type: 'text', text: 'tersimpan di sepatu.' },
        ] },
      ],
    }, 8)
    await DB.batch([
      DB.prepare('UPDATE volumes SET position = 16 WHERE id = ?').bind(f.body.volumeId),
      DB.prepare('UPDATE chapters SET position = 5 WHERE id = ?').bind(f.body.chapterId),
      futureVolume.statement, emptyVolume.statement, previousVolume.statement, openingVolume.statement,
      // Unselected chapters deliberately have schemas that could not be parsed as prose.
      chapter(futureVolume.id, 2, { futureVolume: 'Jangan kirim volume mendatang' }, 1, 99).statement,
      chapter(f.body.volumeId, 8, { futureChapter: 'Jangan kirim bab mendatang' }, 1, 99).statement,
      previous.statement,
      chapter(previousVolume.id, 3, { omitted: 'Jangan kirim bagian yang dilewatkan' }, 1, 99).statement,
      opening.statement,
    ])
    const snapshot = () => DB.batch([
      DB.prepare('SELECT * FROM stories WHERE id = ?').bind(f.body.storyId),
      DB.prepare('SELECT * FROM volumes WHERE story_id = ? ORDER BY position').bind(f.body.storyId),
      DB.prepare(`SELECT chapters.* FROM chapters JOIN volumes ON volumes.id = chapters.volume_id
        WHERE volumes.story_id = ? ORDER BY volumes.position, chapters.position`).bind(f.body.storyId),
      DB.prepare('SELECT * FROM ai_usage_daily ORDER BY day_utc, subject_key'),
    ]).then((results) => results.map(({ results }) => results))
    const before = await snapshot()

    const provider = vi.fn<ContinuationProvider>().mockResolvedValue({ ...suggestion, passageId: 'p2' })
    const response = await post(createApp(provider), { ...f.body, cursor: { block: 0, offset: prefix.length } },
      f.cookie, { 'X-Inku-User': f.user.id })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe(noStore)
    expect(provider.mock.calls).toEqual([[{ language: 'id', excerpts: [
      { id: 'p1', text: openingText }, { id: 'p2', text: quote }, { id: 'p3', text: prefix },
    ] }]])
    expect(await response.json()).toEqual({
      version: 2, partialContext: true, prose: suggestion.prose, observation: suggestion.observation,
      citation: { chapterId: previous.id, chapterVersion: 8, block: 1, start: 0, end: quote.length, quote },
    })
    expect(await snapshot()).toEqual(before)
  })

  it('sends manuscript excerpts but no deck text or link labels to the simulated provider', async () => {
    const text = 'Mara watched the ferry come in.'
    const f = await fixture(prose(text))
    const deck = `/stories/${f.body.storyId}/deck`
    const create = async (draft: DeckDraft) => {
      const response = await api(deck, 'POST', f.cookie, draft)
      expect(response.status).toBe(201)
      return (await readJson<{ entry: DeckEntry }>(response)).entry
    }
    const mara = await create({
      kind: 'character', name: 'Mara', summary: 'A deck-only summary', details: { aliases: 'An unpublished alias' },
    })
    const item = await create({
      kind: 'item', name: 'An unmentioned compass', summary: '', details: { ownership: 'Private inventory' },
    })
    const linked = await api(`${deck}/${mara.id}/links`, 'POST', f.cookie, {
      targetId: item.id, label: 'An unpublished connection',
    })
    expect(linked.status).toBe(201)

    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const response = await post(createApp(provider), {
      ...f.body, cursor: { block: 0, offset: text.length },
    }, f.cookie)
    expect(response.status).toBe(200)
    expect(provider.mock.calls).toEqual([[{ language: 'id', excerpts: [{ id: 'p1', text }] }]])
  })

  it('deduplicates the opening when it is the previous chapter and uses it at an empty active cursor', async () => {
    const quote = 'The brass token was in her boot.'
    const f = await fixture(prose(quote))
    const second = chapter(f.body.volumeId, 6, DEFAULT_DOC, 4)
    await second.statement.run()
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue({
      observation: 'The token is still in her boot.', prose: 'She slipped off the boot.', passageId: 'p1',
    })
    const response = await post(createApp(provider), {
      ...f.body, chapterId: second.id, chapterVersion: 4, language: 'en',
    }, f.cookie)
    expect(response.status).toBe(200)
    expect(provider.mock.calls).toEqual([[{ language: 'en', excerpts: [{ id: 'p1', text: quote }] }]])
    expect(await response.json()).toEqual({
      version: 4, partialContext: false, observation: 'The token is still in her boot.', prose: 'She slipped off the boot.',
      citation: { chapterId: f.body.chapterId, chapterVersion: 2, block: 0, start: 0, end: quote.length, quote },
    })
  })

  it('reports no context without calling the provider, even when later text exists', async () => {
    const f = await fixture()
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const target = createApp(provider)
    async function check(version: number, offset: number) {
      const response = await post(target, { ...f.body, chapterVersion: version, cursor: { block: 0, offset } }, f.cookie)
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe(noStore)
      expect(await response.json()).toEqual({ version, partialContext: false, prose: null, observation: null, citation: null })
    }
    await check(1, 0)
    await chapter(f.body.volumeId, 3, prose('Bab mendatang')).statement.run()
    const content = prose('   Teks setelah kursor.', 'Blok setelah kursor.')
    expect((await api(`/chapters/${f.body.chapterId}`, 'PUT', f.cookie, { version: 1, content })).status).toBe(200)
    await check(2, 3)
    expect(provider).not.toHaveBeenCalled()
  })

  it('rejects stale requests before calling and discards results if active, opening or previous versions change', async () => {
    const f = await fixture(prose('Pembukaan'))
    const previous = chapter(f.body.volumeId, 4, prose('Sebelumnya'))
    const active = chapter(f.body.volumeId, 8, prose('Hari ini'))
    await env.DB.batch([previous.statement, active.statement])
    const body = { ...f.body, chapterId: active.id, chapterVersion: 1, cursor: { block: 0, offset: 8 } }
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const target = createApp(provider)
    await expectError(await post(target, { ...body, chapterVersion: 2 }, f.cookie), 409, 'VERSION_CONFLICT',
      { currentVersion: 1 })
    expect(provider).not.toHaveBeenCalled()

    for (const id of [previous.id, f.body.chapterId, active.id]) {
      provider.mockImplementationOnce(async () => {
        await env.DB.prepare('UPDATE chapters SET version = version + 1 WHERE id = ?').bind(id).run()
        return suggestion
      })
      await expectError(await post(target, body, f.cookie), 409, 'VERSION_CONFLICT',
        id === active.id ? { currentVersion: 2 } : {})
    }
    expect(provider).toHaveBeenCalledTimes(3)
  })

  it('discards a result when source selection or active ownership changes while the provider is pending', async () => {
    const f = await fixture(prose('Permulaan'))
    const recipient = await writer()
    const active = chapter(f.body.volumeId, 8, prose('Hari ini'))
    await active.statement.run()
    const body = { ...f.body, chapterId: active.id, chapterVersion: 1 }
    const provider = vi.fn<ContinuationProvider>()
      .mockImplementationOnce(async () => {
        await chapter(f.body.volumeId, 4, prose('Pendatang baru')).statement.run()
        return suggestion
      })
      .mockImplementationOnce(async () => {
        await env.DB.prepare('UPDATE stories SET user_id = ? WHERE id = ?').bind(recipient.user.id, body.storyId).run()
        return suggestion
      })
    const target = createApp(provider)
    await expectError(await post(target, body, f.cookie), 409, 'VERSION_CONFLICT')
    await expectError(await post(target, body, f.cookie), 404, 'NOT_FOUND')
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('validates stored schema and prose in selected sources without involving the provider', async () => {
    const f = await fixture(prose('Saksi sebelumnya.'))
    const active = chapter(f.body.volumeId, 4, prose('Sekarang.'), 1, 2)
    await active.statement.run()
    const body = { ...f.body, chapterId: active.id, chapterVersion: 1 }
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const target = createApp(provider)
    await expectError(await post(target, body, f.cookie), 503, 'DEPENDENCY_UNAVAILABLE')
    await env.DB.batch([
      env.DB.prepare('UPDATE chapters SET schema_version = 1 WHERE id = ?').bind(active.id),
      env.DB.prepare('UPDATE chapters SET schema_version = 2 WHERE id = ?').bind(f.body.chapterId),
    ])
    await expectError(await post(target, body, f.cookie), 503, 'DEPENDENCY_UNAVAILABLE')
    await env.DB.prepare('UPDATE chapters SET schema_version = 1, content_json = ? WHERE id = ?')
      .bind(JSON.stringify({ type: 'doc', content: [{ type: 'codeBlock' }] }), f.body.chapterId).run()
    await expectError(await post(target, body, f.cookie), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(provider).not.toHaveBeenCalled()
  })

  it('withholds unsupported observations and citations, rejects malformed/oversized results, and sanitizes provider errors', async () => {
    const text = 'Hujan berhenti.'
    const f = await fixture(prose(text))
    const body = { ...f.body, cursor: { block: 0, offset: text.length } }
    const provider = vi.fn<ContinuationProvider>()
    const target = createApp(provider)
    for (const passageId of [null, 'p999', `${f.body.chapterId}:2:0:0:${text.length}`]) {
      provider.mockResolvedValueOnce({ ...suggestion, passageId })
      const response = await post(target, body, f.cookie)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        version: 2, partialContext: false, prose: suggestion.prose, observation: null, citation: null,
      })
    }
    for (const malformed of [
      'not a JSON object', [], { prose: 'incomplete' },
      { ...suggestion, quote: 'Kutipan palsu' }, { ...suggestion, observation: 5 },
      { ...suggestion, passageId: [] }, { ...suggestion, passageId: 'p'.repeat(65) },
      { ...suggestion, observation: '界'.repeat(401) }, { ...suggestion, prose: '界'.repeat(2667) },
      { ...suggestion, prose: '  ' },
    ]) {
      provider.mockResolvedValueOnce(malformed)
      await expectError(await post(target, body, f.cookie), 502, 'BAD_INFERENCE')
    }
    provider.mockRejectedValueOnce(new Error('Provider failure includes private text'))
    await expectError(await post(target, body, f.cookie), 503, 'DEPENDENCY_UNAVAILABLE')
  })

  it('keeps the serialized excerpt array within 19,200 UTF-8 bytes', async () => {
    const text = '界\\"🪶'.repeat(10_000)
    const f = await fixture(prose(text))
    const provider = vi.fn<ContinuationProvider>().mockResolvedValue(suggestion)
    const response = await post(createApp(provider), {
      ...f.body, cursor: { block: 0, offset: text.length },
    }, f.cookie)
    expect(response.status).toBe(200)
    expect(provider).toHaveBeenCalledOnce()
    const [[input]] = provider.mock.calls
    const bytes = measureBytes(JSON.stringify(input.excerpts))
    expect(bytes).toBeLessThanOrEqual(19_200)
    expect(bytes).toBeGreaterThan(18_000)
    expect(await response.json()).toMatchObject({ partialContext: true })
  })

  describe('default path with opt-in, fake bindings and real D1', () => {
    const testOrigin = 'https://writing.example.test'
    const model = '@cf/google/gemma-4-26b-a4b-it'
    const paragraph = 'Token feri 🪶 tersimpan di sepatu.'
    const day = () => new Date(Date.now()).toISOString().slice(0, 10)
    const tomorrow = () => new Date(Date.parse(`${day()}T00:00:00Z`) + 86_400_000).toISOString()

    function completion(output: unknown) {
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }
    }

    function config() {
      const run = vi.fn().mockResolvedValue(completion(suggestion))
      const limit = vi.fn<(input: RateLimitOptions) => Promise<RateLimitOutcome>>().mockResolvedValue({ success: true })
      const bindings: ApiEnv['Bindings'] = {
        ...env, BETTER_AUTH_URL: testOrigin, AI_ENABLED: 'true',
        AI: { run } as unknown as Env['AI'], AI_RATE: { limit },
      }
      return { bindings, limit, run }
    }

    async function anchored(bindings: AuthEnv, text = paragraph) {
      const f = await fixture(prose(`${text} Jangan kirim teks setelah kursor.`, 'Blok selanjutnya.'), bindings)
      f.body.cursor.offset = text.length
      return f
    }

    function request(bindings: ApiEnv['Bindings'], f: Awaited<ReturnType<typeof fixture>>, body: unknown = f.body) {
      return post(app, body, f.cookie, { 'X-Inku-User': f.user.id }, bindings)
    }

    function seed(key: string, count: number, date = day()) {
      return env.DB.prepare('INSERT INTO ai_usage_daily VALUES (?, ?, ?)').bind(date, key, count).run()
    }

    async function usage(date = day()) {
      const { results } = await env.DB.prepare('SELECT * FROM ai_usage_daily WHERE day_utc = ?').bind(date)
        .all<{ subject_key: string; request_count: number }>()
      return Object.fromEntries(results.map(({ subject_key, request_count }) => [subject_key, request_count]))
    }

    beforeEach(async () => {
      await env.DB.prepare('DELETE FROM ai_usage_daily').run()
    })

    it('fails closed for disabled/missing config, unavailable bindings, and limiter errors', async () => {
      const { bindings, run, limit } = config()
      const f = await anchored(bindings)
      for (const overrides of [
        { AI_ENABLED: undefined }, { AI_ENABLED: 'false' }, { AI_ENABLED: 'TRUE' },
        { AI: undefined }, { AI_RATE: undefined },
      ]) {
        await expectError(await request({ ...bindings, ...overrides }, f), 503, 'DEPENDENCY_UNAVAILABLE')
      }
      expect(limit).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      expect(await usage()).toEqual({})

      limit.mockRejectedValueOnce(new Error('Unsanitized limiter error'))
      await expectError(await request(bindings, f), 503, 'DEPENDENCY_UNAVAILABLE')
      expect(limit.mock.calls).toEqual([[{ key: f.user.id }]])
      expect(run).not.toHaveBeenCalled()
      expect(await usage()).toEqual({})
    })

    it('blocks localhost and mismatched request hostnames before rate limiting or inference', async () => {
      const { bindings, run, limit } = config()
      for (const localOrigin of [origin, 'https://localhost:5173', 'https://writing.localhost:5173']) {
        const localAuth = { ...bindings, BETTER_AUTH_URL: localOrigin }
        await expectError(await request(localAuth, await anchored(localAuth)), 503, 'DEPENDENCY_UNAVAILABLE')
      }
      const f = await anchored(bindings)
      await expectError(await app.request('https://other.example.test/api/ai/continue', {
        method: 'POST', headers: {
          origin: testOrigin, cookie: f.cookie, 'content-type': 'application/json', 'X-Inku-User': f.user.id,
        },
        body: JSON.stringify(f.body),
      }, bindings), 503, 'DEPENDENCY_UNAVAILABLE')
      expect(limit).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      expect(await usage()).toEqual({})
    })

    it('checks Origin and session before the limiter, then validates ownership, cursor and context before daily quota', async () => {
      const { bindings, run, limit } = config()
      const f = await anchored(bindings)
      const other = await fixture(undefined, bindings)
      await expectError(await post(app, f.body, f.cookie, { Origin: origin }, bindings), 403, 'FORBIDDEN_ORIGIN')
      await expectError(await post(app, f.body, undefined, undefined, bindings), 401, 'UNAUTHENTICATED')
      await expectError(await post(app, f.body, other.cookie, { 'X-Inku-User': f.user.id }, bindings), 401, 'UNAUTHENTICATED')
      expect(limit).not.toHaveBeenCalled()

      await expectError(await request(bindings, other, f.body), 404, 'NOT_FOUND')
      await expectError(await request(bindings, f, { ...f.body, volumeId: other.body.volumeId }), 404, 'NOT_FOUND')
      await expectError(await request(bindings, f, { ...f.body, chapterVersion: 1 }), 409, 'VERSION_CONFLICT', {
        currentVersion: 2,
      })
      await expectError(await request(bindings, f, { ...f.body, text: 'raw client manuscript' }), 400, 'VALIDATION')
      await expectError(await request(bindings, f, { ...f.body, cursor: { block: 40, offset: 0 } }), 400, 'VALIDATION')
      const noContext = await request(bindings, other)
      expect(noContext.status).toBe(200)
      expect(noContext.headers.get('Cache-Control')).toBe(noStore)
      expect(await noContext.json()).toEqual({
        version: 1, partialContext: false, prose: null, observation: null, citation: null,
      })
      expect(limit.mock.calls).toEqual([other, f, f, f, f, other].map(({ user }) => [{ key: user.id }]))
      expect(run).not.toHaveBeenCalled()
      expect(await usage()).toEqual({})
    })

    it('reserves before Gemma and sends only bounded aliases and prose for Indonesian and English', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      const second = await anchored(bindings, 'She checked for the old key.')
      const english = { observation: 'The key may still open the gate.', prose: 'She turned it in the lock.', passageId: 'p1' }
      for (const [i, target, language, text, output] of [
        [1, f, 'id', paragraph, suggestion],
        [2, second, 'en', 'She checked for the old key.', english],
      ] as const) {
        run.mockImplementationOnce(async () => {
          expect(await usage()).toMatchObject({ global: i, [`u:${target.user.id}`]: 1 })
          return completion(output)
        })
        const result = await request(bindings, target, { ...target.body, language })
        expect(result.status).toBe(200)
        expect(result.headers.get('Cache-Control')).toBe(noStore)
        expect(await result.json()).toEqual({
          version: 2, partialContext: false, prose: output.prose, observation: output.observation,
          citation: { chapterId: target.body.chapterId, chapterVersion: 2, block: 0, start: 0, end: text.length, quote: text },
        })
        const [name, input] = run.mock.calls[i - 1]
        expect(name).toBe(model)
        expect(input).toMatchObject({
          stream: false, max_completion_tokens: 512, response_format: { type: 'json_schema' },
        })
        expect(input.messages.map(({ role }: { role: string }) => role)).toEqual(['system', 'user'])
        expect(JSON.parse(input.messages[1].content)).toEqual({ language, excerpts: [{ id: 'p1', text }] })
        expect(JSON.stringify(input)).not.toContain(target.body.chapterId)
        expect(JSON.stringify(input)).not.toContain(target.user.id)
      }
      expect(run).toHaveBeenCalledTimes(2)
    })

    it('charges once with no retry for malformed responses and provider failures; only 3036 maps to provider exhaustion', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      run.mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: 'private fragment{' } }] })
        .mockResolvedValueOnce(completion({ ...suggestion, quote: 'generated quote' }))
        .mockRejectedValueOnce(new Error('3036: private provider body'))
        .mockRejectedValueOnce(new Error('3040: private provider body'))
      for (const [i, status, code] of [
        [1, 502, 'BAD_INFERENCE'], [2, 502, 'BAD_INFERENCE'], [3, 429, 'AI_PROVIDER_EXHAUSTED'],
        [4, 503, 'DEPENDENCY_UNAVAILABLE'],
      ] as const) {
        const result = await request(bindings, f)
        expect(result.headers.get('Retry-After')).toBeNull() // Provider window is not known to the Worker.
        await expectError(result, status, code)
        expect(run).toHaveBeenCalledTimes(i)
        expect(await usage()).toEqual({ global: i, [`u:${f.user.id}`]: i })
      }
    })

    it('still checks for a stale snapshot after reserved inference and withholds unknown aliases', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      run.mockResolvedValueOnce(completion({ ...suggestion, passageId: 'p999' }))
      const result = await request(bindings, f)
      expect(result.status).toBe(200)
      expect(await result.json()).toEqual({
        version: 2, partialContext: false, prose: suggestion.prose, observation: null, citation: null,
      })
      run.mockImplementationOnce(async () => {
        await env.DB.prepare('UPDATE chapters SET version = 3 WHERE id = ?').bind(f.body.chapterId).run()
        return completion(suggestion)
      })
      await expectError(await request(bindings, f), 409, 'VERSION_CONFLICT', { currentVersion: 3 })
      expect(run).toHaveBeenCalledTimes(2)
      expect(await usage()).toEqual({ global: 2, [`u:${f.user.id}`]: 2 })
    })

    it('uses the session user as burst key and rejects before snapshot or daily quota when blocked', async () => {
      const { bindings, run, limit } = config()
      const f = await anchored(bindings)
      const perAccount = new Map<string, number>()
      limit.mockImplementation(async ({ key }) => {
        const count = (perAccount.get(key) ?? 0) + 1
        perAccount.set(key, count)
        return { success: count <= 3 }
      })
      await expectError(await request(bindings, f, { fixture: true }), 400, 'VALIDATION')
      for (let n = 0; n < 2; n++) expect((await request(bindings, f)).status).toBe(200)
      const denied = await request(bindings, f, { bad: true })
      expect(denied.headers.get('Retry-After')).toBe('60')
      await expectError(denied, 429, 'AI_RATE_LIMIT')
      expect(limit.mock.calls).toEqual(Array.from({ length: 4 }, () => [{ key: f.user.id }]))
      expect(run).toHaveBeenCalledTimes(2)
      expect(await usage()).toEqual({ global: 2, [`u:${f.user.id}`]: 2 })
    })

    it('leaves both counters unchanged if either daily quota is full, even when the other key is absent', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      const account = `u:${f.user.id}`
      await seed(account, 10)
      const accountDenied = await request(bindings, f)
      expect(Number(accountDenied.headers.get('Retry-After'))).toBeGreaterThan(0)
      expect(Number(accountDenied.headers.get('Retry-After'))).toBeLessThanOrEqual(86_400)
      await expectError(accountDenied, 429, 'AI_ACCOUNT_DAILY', { resetAt: tomorrow() })
      expect(await usage()).toEqual({ [account]: 10 })

      await seed('global', 100)
      await expectError(await request(bindings, f), 429, 'AI_ACCOUNT_DAILY', { resetAt: tomorrow() })
      await env.DB.prepare('DELETE FROM ai_usage_daily WHERE subject_key = ?').bind(account).run()
      await expectError(await request(bindings, f), 429, 'AI_GLOBAL_DAILY', { resetAt: tomorrow() })
      expect(await usage()).toEqual({ global: 100 })
      expect(run).not.toHaveBeenCalled()
    })

    it('permits exactly one simultaneous reservation at the account boundary', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      const account = `u:${f.user.id}`
      await seed(account, 9)
      const responses = await Promise.all([request(bindings, f), request(bindings, f)])
      expect(responses.map((r) => r.status).sort()).toEqual([200, 429])
      await expectError(responses.find((r) => r.status === 429)!, 429, 'AI_ACCOUNT_DAILY', { resetAt: tomorrow() })
      expect(await usage()).toEqual({ global: 1, [account]: 10 })
      expect(run).toHaveBeenCalledOnce()
    })

    it('permits exactly one simultaneous reservation across accounts at the global boundary', async () => {
      const { bindings, run } = config()
      const writers = [await anchored(bindings), await anchored(bindings)]
      await seed('global', 99)
      const responses = await Promise.all(writers.map((f) => request(bindings, f)))
      expect(responses.map((r) => r.status).sort()).toEqual([200, 429])
      const winner = writers[responses.findIndex((r) => r.status === 200)]
      await expectError(responses.find((r) => r.status === 429)!, 429, 'AI_GLOBAL_DAILY', { resetAt: tomorrow() })
      expect(await usage()).toEqual({ global: 100, [`u:${winner.user.id}`]: 1 })
      expect(run).toHaveBeenCalledOnce()
    })

    it('starts fresh counters at UTC midnight without mutating the previous day', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      const account = `u:${f.user.id}`
      const previous = day()
      const next = tomorrow()
      await seed(account, 10, previous)
      await seed('global', 100, previous)
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(next) - 500)
      try {
        const denied = await request(bindings, f)
        expect(denied.headers.get('Retry-After')).toBe('1')
        await expectError(denied, 429, 'AI_ACCOUNT_DAILY', { resetAt: next })
        clock.mockReturnValue(Date.parse(next))
        expect((await request(bindings, f)).status).toBe(200)
        expect(await usage()).toEqual({ global: 1, [account]: 1 })
        expect(await usage(previous)).toEqual({ global: 100, [account]: 10 })
      } finally {
        clock.mockRestore()
      }
      expect(run).toHaveBeenCalledOnce()
    })

    it('fails closed and rolls back the other row when the daily write throws a D1 fault', async () => {
      const { bindings, run } = config()
      const f = await anchored(bindings)
      const account = `u:${f.user.id}`
      await seed(account, 3)
      // The second input row errors, after the account would have been incremented.
      await env.DB.prepare(`CREATE TRIGGER reject_global BEFORE INSERT ON ai_usage_daily
        WHEN NEW.subject_key = 'global' BEGIN SELECT RAISE(ABORT, 'internal fixture fault'); END`).run()
      try {
        await expectError(await request(bindings, f), 503, 'DEPENDENCY_UNAVAILABLE')
        expect(await usage()).toEqual({ [account]: 3 })
        expect(run).not.toHaveBeenCalled()
      } finally {
        await env.DB.prepare('DROP TRIGGER reject_global').run()
      }
    })
  })
})

describe('knowledge integration (M20-M23, local only)', integration, () => {
  // Registration smoke tests for the default app: an unregistered path would
  // answer 404 even unauthenticated, so 401/403/503 responses below prove the
  // routes are mounted. Inference always uses fake bindings; nothing here
  // calls a live model.
  const doc = (text: string): ProseDocument => ({
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })

  async function storyFixture() {
    const owner = await writer()
    const story = await readStory(await stories('', 'POST', owner.cookie, {}))
    const [volume] = story.volumes
    const [chapter] = volume.chapters
    return { ...owner, story, volume, chapter }
  }

  it('gates extraction before any model call and rejects forged enablement', async () => {
    const f = await storyFixture()
    const body = {
      storyId: f.story.id, volumeId: f.volume.id, chapterId: f.chapter.id,
      chapterVersion: f.chapter.version, language: 'en',
    }
    const headers = { origin, 'content-type': 'application/json' }
    // Unauthenticated and wrong-Origin requests never reach inference.
    await expectError(await app.request(origin + '/api/ai/extract', {
      method: 'POST', headers, body: JSON.stringify(body),
    }, env), 401, 'UNAUTHENTICATED')
    await expectError(await app.request(origin + '/api/ai/extract', {
      method: 'POST', headers: { ...headers, origin: 'https://foreign.example', cookie: f.cookie },
      body: JSON.stringify(body),
    }, env), 403, 'FORBIDDEN_ORIGIN')
    await expectError(await api('/ai/extract', 'POST', f.cookie, body), 503, 'DEPENDENCY_UNAVAILABLE')

    // Even with fake AI bindings present, localhost and a missing opt-in fail
    // closed, and request headers cannot change that.
    const run = vi.fn().mockResolvedValue(gemmaResult({ candidates: [] }))
    const limit = vi.fn().mockResolvedValue({ success: true })
    const localBindings = { ...env, AI: { run } as unknown as Env['AI'], AI_RATE: { limit } }
    await expectError(await api('/ai/extract', 'POST', f.cookie, body, localBindings), 503, 'DEPENDENCY_UNAVAILABLE')
    const httpsOrigin = 'https://knowledge.example.test'
    const httpsOwner = await writer(undefined, { ...env, BETTER_AUTH_URL: httpsOrigin })
    const httpsStory = await readStory(await api('/stories', 'POST', httpsOwner.cookie, {}, { ...env, BETTER_AUTH_URL: httpsOrigin }))
    const [httpsVolume] = httpsStory.volumes
    const [httpsChapter] = httpsVolume.chapters
    const httpsBindings = { ...localBindings, BETTER_AUTH_URL: httpsOrigin }
    await expectError(await app.request(httpsOrigin + '/api/ai/extract', {
      method: 'POST',
      headers: {
        origin: httpsOrigin, cookie: httpsOwner.cookie, 'content-type': 'application/json',
        'X-Inku-User': httpsOwner.user.id, 'AI-Enabled': 'true', 'X-Inku-Fixture': 'true',
      },
      body: JSON.stringify({
        storyId: httpsStory.id, volumeId: httpsVolume.id, chapterId: httpsChapter.id,
        chapterVersion: httpsChapter.version, language: 'en',
      }),
    }, httpsBindings), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(run).not.toHaveBeenCalled()
    expect(limit).not.toHaveBeenCalled()
  })

  it('extracts through fake bindings for the owner and hides foreign scope', async () => {
    const f = await knowledgeFixture({ migrations: ['0006_chapter_summaries.sql', '0007_volume_summaries.sql'] })
    try {
      const [volume] = f.story.volumes
      const [chapter] = volume.chapters
      const saved = await f.api('/chapters/' + chapter.id, 'PUT', {
        version: chapter.version, content: doc('Mara waited by the harbor.'),
      })
      expect(saved.status).toBe(200)
      f.run.mockResolvedValue(gemmaResult({
        candidates: [{ kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', passageId: 'p1' }],
      }))
      const extracted = await f.api('/ai/extract', 'POST', {
        storyId: f.story.id, volumeId: volume.id, chapterId: chapter.id,
        chapterVersion: chapter.version + 1, language: 'en',
      })
      expect(extracted.status).toBe(200)
      expect(await extracted.json()).toEqual({
        version: chapter.version + 1, partialContext: false,
        candidates: [{ kind: 'character', name: 'Mara', summary: 'Waits by the harbor.', quote: 'Mara waited by the harbor.' }],
      })
      expect(f.run).toHaveBeenCalledOnce()
      expect(f.run.mock.calls[0][0]).toBe('@cf/google/gemma-4-26b-a4b-it')

      const other = await f.anotherUser()
      const [otherVolume] = other.story.volumes
      const [otherChapter] = otherVolume.chapters
      f.run.mockClear()
      await expectError(await f.api('/ai/extract', 'POST', {
        storyId: other.story.id, volumeId: otherVolume.id, chapterId: otherChapter.id,
        chapterVersion: otherChapter.version, language: 'en',
      }), 404, 'NOT_FOUND')
      expect(f.run).not.toHaveBeenCalled()
    } finally {
      await f.dispose()
    }
  })

  it('approves a suggestion once through the default app and deduplicates by name', async () => {
    const f = await storyFixture()
    const foreign = await storyFixture()
    const draft: DeckDraft = { kind: 'character', name: 'Mara', summary: 'A cartographer', details: {} }
    const body = { chapterId: f.chapter.id, chapterVersion: f.chapter.version, draft }
    const path = '/stories/' + f.story.id + '/deck/approve'
    await expectError(await api(path, 'POST', undefined, body), 401, 'UNAUTHENTICATED')

    const created = await api(path, 'POST', f.cookie, body)
    expect(created.status).toBe(201)
    const { entry } = await readJson<{ entry: DeckEntry }>(created)
    expect(entry).toMatchObject({ ...draft, storyId: f.story.id, version: 1 })

    const duplicate = await api(path, 'POST', f.cookie, { ...body, draft: { ...draft, summary: 'Other' } })
    expect(duplicate.status).toBe(200)
    expect(await duplicate.json()).toEqual({ duplicate: entry })

    await expectError(await api(path, 'POST', foreign.cookie, body), 404, 'NOT_FOUND')
    await expectError(await api('/stories/' + foreign.story.id + '/deck/approve', 'POST', f.cookie, {
      ...body, chapterId: foreign.chapter.id, chapterVersion: foreign.chapter.version,
    }), 404, 'NOT_FOUND')
  })

  it('reads, saves and stales a chapter summary without inference', async () => {
    const f = await storyFixture()
    const foreign = await storyFixture()
    const path = '/chapters/' + f.chapter.id + '/summary'
    await expectError(await api(path, 'GET', undefined), 401, 'UNAUTHENTICATED')
    await expectError(await api(path, 'GET', foreign.cookie), 404, 'NOT_FOUND')

    const empty = await api(path, 'GET', f.cookie)
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({
      version: 0, text: '', source: String(f.chapter.version), stale: false, included: 1, total: 1,
    })

    const saved = await api(path, 'PUT', f.cookie, {
      version: 0, source: String(f.chapter.version), text: 'Mara waits by the harbor.',
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({
      version: 1, text: 'Mara waits by the harbor.', source: String(f.chapter.version),
      stale: false, included: 1, total: 1,
    })

    // Generation is gated like continuation: with inference disabled locally
    // it answers 503 and persists nothing.
    await expectError(await api(path, 'POST', f.cookie, {
      version: 1, source: String(f.chapter.version), language: 'en',
    }), 503, 'DEPENDENCY_UNAVAILABLE')
    expect(await (await api(path, 'GET', f.cookie)).json()).toMatchObject({ version: 1, text: 'Mara waits by the harbor.' })

    const bumped = await api('/chapters/' + f.chapter.id, 'PUT', f.cookie, {
      version: f.chapter.version, content: doc('Mara left the harbor at dawn.'),
    })
    expect(bumped.status).toBe(200)
    expect(await (await api(path, 'GET', f.cookie)).json()).toEqual({
      version: 1, text: 'Mara waits by the harbor.', source: String(f.chapter.version + 1),
      stale: true, included: 1, total: 1,
    })
  })

  it('reads and saves a volume summary scoped to its owner', async () => {
    const f = await storyFixture()
    const foreign = await storyFixture()
    const path = '/volumes/' + f.volume.id + '/summary'
    await expectError(await api(path, 'GET', undefined), 401, 'UNAUTHENTICATED')
    await expectError(await api(path, 'GET', foreign.cookie), 404, 'NOT_FOUND')

    const empty = await api(path, 'GET', f.cookie)
    expect(empty.status).toBe(200)
    const state = await readJson<{ version: number; source: string; included: number; total: number }>(empty)
    expect(state).toMatchObject({ version: 0, text: '', included: 0, total: 1 })

    const saved = await api(path, 'PUT', f.cookie, {
      version: state.version, source: state.source, text: 'Opening volume: Mara waits.',
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ version: 1, text: 'Opening volume: Mara waits.', stale: false })
    await expectError(await api(path, 'PUT', f.cookie, {
      version: state.version, source: state.source, text: 'Stale overwrite.',
    }), 409, 'VERSION_CONFLICT', { currentVersion: 1 })
    // Generation from the current fingerprint is gated like chapter summaries.
    const current = await readJson<{ version: number; source: string }>(await api(path, 'GET', f.cookie))
    await expectError(await api(path, 'POST', f.cookie, {
      version: current.version, source: current.source, language: 'en',
    }), 503, 'DEPENDENCY_UNAVAILABLE')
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

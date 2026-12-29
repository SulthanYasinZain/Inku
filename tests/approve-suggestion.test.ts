
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { URL } from 'node:url'
import { makeSignature } from 'better-auth/crypto'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import type { DeckDraft, DeckEntry } from '../shared/decks'
import type { ApiEnv } from '../worker/api'
import approveRoutes, { parseApproveRequest } from '../worker/approveSuggestion'
import { createAuth, type AuthEnv } from '../worker/auth'

const origin = 'http://localhost:5173'
const secret = 'test-fixture-only-not-for-deployment'
const noStore = 'private, no-store'
const googleFixture = { method: 'oauth', oauth: { providerId: 'google' } }
let proxy: PlatformProxy<Pick<AuthEnv, 'DB'>>
let fixtureDir: string | undefined
let env: AuthEnv

// Mount only the owned routes, mirroring worker/index.ts middleware, so this
// suite does not depend on the integration agent wiring worker/index.ts yet.
const app = new Hono<ApiEnv>()
app.use('/api/*', async (c, next) => {
  c.set('requestId', crypto.randomUUID())
  await next()
  c.header('Cache-Control', 'private, no-store')
})
app.route('/', approveRoutes)

async function writer(email = `${crypto.randomUUID()}@example.test`) {
  const auth = await createAuth(env).$context
  const user = await auth.internalAdapter.createUser(
    { email, name: 'Test Writer', emailVerified: true }, googleFixture)
  const session = await auth.internalAdapter.createSession(user.id)
  const signedToken = `${session.token}.${await makeSignature(session.token, secret)}`
  return {
    user,
    cookie: `${auth.authCookies.sessionToken.name}=${encodeURIComponent(signedToken)}`,
  }
}

async function expectError(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe(noStore)
  expect(await response.json()).toEqual({ error: { code, requestId: expect.any(String), ...details } })
}

const chapterContent = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mara waited by the harbor.' }] }],
}

async function fixture() {
  const owner = await writer()
  const storyId = crypto.randomUUID()
  const volumeId = crypto.randomUUID()
  const chapterId = crypto.randomUUID()
  const now = 1000
  await env.DB.batch([
    env.DB.prepare("INSERT INTO stories (id, user_id, slot, title, cover_color, created_at, updated_at) VALUES (?, ?, 1, ?, 'stone', ?, ?)")
      .bind(storyId, owner.user.id, 'Story', now, now),
    env.DB.prepare('INSERT INTO volumes (id, story_id, position, title, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)')
      .bind(volumeId, storyId, 'Volume 1', now, now),
    env.DB.prepare('INSERT INTO chapters (id, volume_id, position, title, content_json, schema_version, version, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 1, 1, ?, ?)')
      .bind(chapterId, volumeId, 'Chapter 1', JSON.stringify(chapterContent), now, now),
  ])
  const request = (body: unknown, overrides: {
    storyId?: string; cookie?: string; userId?: string; raw?: string; origin?: string
  } = {}) => {
    const headers = new Headers({ origin: overrides.origin ?? origin })
    if (overrides.cookie !== undefined) headers.set('cookie', overrides.cookie)
    else headers.set('cookie', owner.cookie)
    headers.set('content-type', 'application/json')
    if (overrides.userId !== undefined) headers.set('X-Inku-User', overrides.userId)
    return app.request(`${origin}/api/stories/${overrides.storyId ?? storyId}/deck/approve`, {
      method: 'POST', headers, body: overrides.raw ?? JSON.stringify(body),
    }, env)
  }
  const approve = (draft: DeckDraft, chapterVersion = 1, overrides: Parameters<typeof request>[1] = {}) =>
    request({ chapterId, chapterVersion, draft }, overrides)
  const entries = async () => {
    const { results } = await env.DB.prepare(
      'SELECT id, story_id AS storyId, kind, name, summary, details_json AS detailsJson, version FROM deck_entries WHERE story_id = ? ORDER BY id',
    ).bind(storyId).all<Omit<DeckEntry, 'details' | 'createdAt' | 'updatedAt'> & { detailsJson: string }>()
    return results
  }
  const chapterRow = () => env.DB.prepare(
    'SELECT version, content_json AS contentJson FROM chapters WHERE id = ?',
  ).bind(chapterId).first<{ version: number; contentJson: string }>()
  return { ...owner, storyId, volumeId, chapterId, request, approve, entries, chapterRow }
}

const mara: DeckDraft = {
  kind: 'character', name: 'Mara', summary: 'A cartographer', details: { motivations: 'Find the coast' },
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'inku-approve-fixture-'))
  const configPath = join(fixtureDir, 'wrangler.json')
  await writeFile(configPath, JSON.stringify({
    name: 'inku-approve-fixture',
    compatibility_date: '2026-12-10',
    d1_databases: [{ binding: 'DB', database_name: 'inku-fixture', database_id: crypto.randomUUID() }],
  }))
  proxy = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] })
  env = { DB: proxy.env.DB, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret }
  for (const file of [
    '0001_auth.sql', '0002_writing.sql', '0003_story_cover.sql', '0004_story_decks.sql', '0005_deck_mentions.sql',
  ]) {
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

describe('parseApproveRequest', () => {
  const chapterId = 'd9428888-122b-4a18-ae35-a4132c2f39c0'
  const valid = { chapterId, chapterVersion: 2, draft: mara }

  it('accepts the exact body and trims the draft through the deck contract', () => {
    expect(parseApproveRequest(JSON.parse(JSON.stringify(valid)))).toEqual(valid)
    expect(parseApproveRequest({
      ...valid, draft: { ...mara, name: '  Mara  ', summary: ' note ' },
    })).toEqual({ ...valid, draft: { ...mara, summary: 'note' } })
  })

  it('rejects missing or extra keys at either level and forged fields', () => {
    for (const key of Object.keys(valid)) {
      expect(parseApproveRequest(Object.fromEntries(
        Object.entries(valid).filter(([field]) => field !== key)))).toBeUndefined()
    }
    for (const value of [
      null, [], 'approve',
      { ...valid, quote: 'forged' },
      { ...valid, entryId: crypto.randomUUID() },
      { ...valid, draft: { ...mara, version: 1 } },
      { ...valid, draft: { ...mara, quote: 'Mara waited' } },
      { ...valid, draft: { ...mara, properties: 'Brass' } },
      { ...valid, chapterVersion: 0 },
      { ...valid, chapterVersion: 1.5 },
      { ...valid, chapterVersion: '2' },
      { ...valid, chapterId: 'not-a-uuid' },
      { ...valid, chapterId: `${chapterId} ` },
    ]) expect(parseApproveRequest(value)).toBeUndefined()
  })
})

describe('POST /api/stories/:storyId/deck/approve', () => {
  it('creates an entry at 201 only against the owned saved chapter version, without touching the manuscript', async () => {
    const f = await fixture()
    const before = await f.chapterRow()
    const response = await f.approve(mara)
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe(noStore)
    const body = await response.json() as { entry: DeckEntry }
    expect(body.entry).toEqual({
      ...mara, id: expect.any(String), storyId: f.storyId, version: 1,
      createdAt: expect.any(Number), updatedAt: expect.any(Number),
    })
    expect(await f.entries()).toHaveLength(1)
    expect(await f.chapterRow()).toEqual(before)
  })

  it('returns the existing entry at 200 for a normalized duplicate and never overwrites it', async () => {
    const f = await fixture()
    const created = await (await f.approve(mara)).json() as { entry: DeckEntry }

    // Case and surrounding whitespace differ; kind and normalized name match.
    const duplicate = await f.approve({ ...mara, name: '  MARA ', summary: 'Different summary', details: { appearance: 'Red coat' } })
    expect(duplicate.status).toBe(200)
    expect(await duplicate.json()).toEqual({ duplicate: created.entry })

    // Same name in another kind is a different entry; same kind and name in a
    // different story is also independent.
    expect((await f.approve({ ...mara, kind: 'item', details: { properties: 'Brass' } })).status).toBe(201)
    const other = await fixture()
    expect((await other.approve(mara)).status).toBe(201)
    expect(await other.entries()).toHaveLength(1)

    const stored = await f.entries()
    expect(stored).toHaveLength(2)
    const character = stored.find((entry) => entry.kind === 'character')!
    expect(character.name).toBe('Mara')
    expect(character.summary).toBe('A cartographer')
    expect(JSON.parse(character.detailsJson)).toEqual({ motivations: 'Find the coast' })
    expect(character.version).toBe(1)
  })

  it('creates exactly one entry under concurrent duplicate approvals', async () => {
    const f = await fixture()
    const responses = await Promise.all([
      f.approve({ ...mara, summary: 'First writer' }),
      f.approve({ ...mara, name: 'mara', summary: 'Second writer' }),
      f.approve({ ...mara, name: 'MARA ', summary: 'Third writer' }),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 201])
    const bodies: ({ entry: DeckEntry } | { duplicate: DeckEntry })[] = []
    for (const response of responses) bodies.push(await response.json())
    const winner = bodies.find((body) => 'entry' in body) as { entry: DeckEntry }
    for (const body of bodies) {
      expect('entry' in body ? body.entry : body.duplicate).toEqual(winner.entry)
    }
    const stored = await f.entries()
    expect(stored).toHaveLength(1)
    expect(stored[0].summary).toBe(winner.entry.summary)
  })

  it('rejects stale chapter versions with the current version and creates nothing', async () => {
    const f = await fixture()
    await expectError(await f.approve(mara, 2), 409, 'VERSION_CONFLICT', { currentVersion: 1 })

    const saved = await env.DB.prepare('UPDATE chapters SET version = 2 WHERE id = ?').bind(f.chapterId).run()
    expect(saved.meta.changes).toBe(1)
    await expectError(await f.approve(mara, 1), 409, 'VERSION_CONFLICT', { currentVersion: 2 })

    // Version wins over an existing duplicate: a stale snapshot must not
    // approve (or dedupe) against a chapter that has since changed.
    expect((await f.approve(mara, 2)).status).toBe(201)
    await expectError(await f.approve({ ...mara, name: 'MARA' }, 1), 409, 'VERSION_CONFLICT', { currentVersion: 2 })
    expect(await f.entries()).toHaveLength(1)
  })

  it('hides foreign and missing stories and chapters behind 404', async () => {
    const f = await fixture()
    const foreign = await fixture()
    const missingChapter = crypto.randomUUID()

    await expectError(await f.approve(mara, 1, { cookie: foreign.cookie }), 404, 'NOT_FOUND')
    await expectError(await f.request({ chapterId: foreign.chapterId, chapterVersion: 1, draft: mara }), 404, 'NOT_FOUND')
    await expectError(await f.request({ chapterId: missingChapter, chapterVersion: 1, draft: mara }), 404, 'NOT_FOUND')
    await expectError(await f.approve(mara, 1, { storyId: foreign.storyId }), 404, 'NOT_FOUND')
    await expectError(await f.approve(mara, 1, { storyId: 'not-a-uuid' }), 404, 'NOT_FOUND')
    expect(await f.entries()).toHaveLength(0)
    expect(await foreign.entries()).toHaveLength(0)
  })

  it('requires session, expected user, and mutation origin like the other deck routes', async () => {
    const f = await fixture()
    const other = await writer()
    await expectError(await f.approve(mara, 1, { cookie: '' }), 401, 'UNAUTHENTICATED')
    await expectError(await f.approve(mara, 1, { userId: other.user.id }), 401, 'UNAUTHENTICATED')
    await expectError(await f.approve(mara, 1, { origin: 'https://foreign.example' }), 403, 'FORBIDDEN_ORIGIN')
    expect(await f.entries()).toHaveLength(0)
  })

  it('rejects extra keys and malformed drafts without creating entries', async () => {
    const f = await fixture()
    for (const body of [
      { chapterId: f.chapterId, chapterVersion: 1, draft: mara, quote: 'forged' },
      { chapterId: f.chapterId, chapterVersion: 1 },
      { chapterId: f.chapterId, chapterVersion: 1, draft: { ...mara, version: 1 } },
      { chapterId: f.chapterId, chapterVersion: 1, draft: { ...mara, name: ' ' } },
      { chapterId: f.chapterId, chapterVersion: '1', draft: mara },
      { chapterId: 'bad', chapterVersion: 1, draft: mara },
    ]) {
      await expectError(await f.request(body), 400, 'VALIDATION')
    }
    await expectError(
      await f.request(undefined, { raw: '{' }), 400, 'VALIDATION')
    expect(await f.entries()).toHaveLength(0)
  })
})

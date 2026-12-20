import { readFile } from 'node:fs/promises'
import { makeSignature } from 'better-auth/crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import { createAuth, type AuthEnv } from '../worker/auth'
import app from '../worker/index'

const origin = 'http://localhost:5173'
const secret = 'test-fixture-only-not-for-deployment'
const noStore = 'private, no-store'
let proxy: PlatformProxy<Pick<AuthEnv, 'DB'>>
let env: AuthEnv

beforeAll(async () => {
  proxy = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [] })
  env = { DB: proxy.env.DB, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret }
  for (const file of ['0001_auth.sql', '0002_writing.sql']) {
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

  const auth = await createAuth(env).$context
  const email = 'writer@example.test'
  const user = await auth.internalAdapter.createUser({ email, name: 'Test Writer', emailVerified: true })
  const session = await auth.internalAdapter.createSession(user.id)
  const signedToken = `${session.token}.${await makeSignature(session.token, secret)}`
  const cookie = `${auth.authCookies.sessionToken.name}=${encodeURIComponent(signedToken)}`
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
  const authorize = new URL((await begin.json()).url)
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
  })
  const db = env.DB
  const story = db.prepare('INSERT INTO stories VALUES (?, ?, ?, ?, 1, 1)')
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

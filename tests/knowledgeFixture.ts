import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { makeSignature } from 'better-auth/crypto'
import { vi } from 'vitest'
import { getPlatformProxy, type PlatformProxy } from 'wrangler'
import type { StoryDetail } from '../shared/contracts'
import type { ApiEnv } from '../worker/api'
import { createAuth, type AuthEnv } from '../worker/auth'
import app from '../worker/index'

const origin = 'https://inku.example.test'
const secret = 'test-fixture-only-not-for-deployment'
const googleFixture = { method: 'oauth', oauth: { providerId: 'google' } }
const defaultMigrations = [
  '0001_auth.sql', '0002_writing.sql', '0003_story_cover.sql', '0004_story_decks.sql', '0005_deck_mentions.sql',
]

// Migrations 0006 and 0007 land with later knowledge milestones and their
// exact filenames are not this fixture's business: apply any present files
// with those prefixes, in order, and skip them until they exist.
async function availableMigrations(extra?: string[]) {
  let discovered: string[] = []
  try {
    discovered = (await readdir(fileURLToPath(new URL('../migrations/', import.meta.url))))
      .filter((file) => /^000[67]_.*\.sql$/.test(file)).sort()
  } catch {
    discovered = []
  }
  return [...new Set([...defaultMigrations, ...discovered, ...(extra ?? [])])]
}

type Api = (path: string, method?: string, body?: unknown) => Promise<Response>

export function gemmaResult(output: unknown) {
  return {
    choices: [{
      finish_reason: 'stop',
      message: {
        content: typeof output === 'string' ? output : JSON.stringify(output),
        refusal: null,
      },
    }],
  }
}

export async function knowledgeFixture(options?: { migrations?: string[] }) {
  let proxy: PlatformProxy<Pick<AuthEnv, 'DB'>> | undefined
  let fixtureDir: string | undefined
  let disposed = false

  const dispose = async () => {
    if (disposed) return
    disposed = true
    try {
      await proxy?.dispose()
    } finally {
      if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true })
    }
  }

  try {
    // Do not load the app's Wrangler config, which includes AI and can pick up .dev.vars.
    fixtureDir = await mkdtemp(join(tmpdir(), 'inku-knowledge-fixture-'))
    const configPath = join(fixtureDir, 'wrangler.json')
    await writeFile(configPath, JSON.stringify({
      name: 'inku-knowledge-fixture',
      compatibility_date: '2026-12-10',
      d1_databases: [{ binding: 'DB', database_name: 'inku-fixture', database_id: crypto.randomUUID() }],
    }))
    proxy = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] })

    const run = vi.fn()
    const limit = vi.fn<(input: RateLimitOptions) => Promise<RateLimitOutcome>>().mockResolvedValue({ success: true })
    const env: ApiEnv['Bindings'] = {
      DB: proxy.env.DB,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: secret,
      AI_ENABLED: 'true',
      AI: { run } as unknown as Env['AI'],
      AI_RATE: { limit },
    }

    for (const file of await availableMigrations(options?.migrations)) {
      const sql = await readFile(fileURLToPath(new URL('../migrations/' + file, import.meta.url)), 'utf8')
      await env.DB.batch(sql.split(';').map((statement) => statement.trim()).filter(Boolean)
        .map((statement) => env.DB.prepare(statement)))
    }

    function requestUrl(path: string) {
      if (/^https?:\/\//i.test(path)) return path
      const withSlash = path.startsWith('/') ? path : `/${path}`
      return withSlash === '/api' || withSlash.startsWith('/api/')
        ? `${origin}${withSlash}`
        : `${origin}/api${withSlash}`
    }

    async function createAccount() {
      const auth = await createAuth(env).$context
      const user = await auth.internalAdapter.createUser(
        { email: `${crypto.randomUUID()}@example.test`, name: 'Test Writer', emailVerified: true },
        googleFixture,
      )
      const session = await auth.internalAdapter.createSession(user.id)
      const signedToken = `${session.token}.${await makeSignature(session.token, secret)}`
      const cookie = `${auth.authCookies.sessionToken.name}=${encodeURIComponent(signedToken)}`
      const api: Api = async (path, method = 'GET', body?: unknown) => {
        const headers = new Headers({ origin, cookie, 'X-Inku-User': user.id })
        if (body !== undefined) headers.set('content-type', 'application/json')
        return app.request(requestUrl(path), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }, env)
      }
      const created = await api('/api/stories', 'POST', {})
      if (created.status !== 201) {
        throw new Error(`knowledgeFixture: failed to create story (${created.status})`)
      }
      const story = ((await created.json()) as { story: StoryDetail }).story
      return { api, story, userId: user.id, cookie }
    }

    const primary = await createAccount()
    const anotherUser = async () => {
      const account = await createAccount()
      return { api: account.api, story: account.story, userId: account.userId, cookie: account.cookie }
    }
    return {
      api: primary.api, story: primary.story, env, run, limit, dispose, anotherUser,
      userId: primary.userId, cookie: primary.cookie, origin,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}
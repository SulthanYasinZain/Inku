import type { Context, MiddlewareHandler } from 'hono'
import { createAuth, type AuthEnv } from './auth'

export type ApiEnv = {
  Bindings: AuthEnv & Partial<Pick<Env, 'AI' | 'AI_RATE'>> & { AI_ENABLED?: string }
  Variables: { requestId: string; userId: string; mutationBody: Uint8Array }
}

const statuses = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  STORY_LIMIT: 409,
  VERSION_CONFLICT: 409,
  TOO_LARGE: 413,
  CHAPTER_TOO_LARGE: 413,
  AI_RATE_LIMIT: 429,
  AI_ACCOUNT_DAILY: 429,
  AI_GLOBAL_DAILY: 429,
  AI_PROVIDER_EXHAUSTED: 429,
  BAD_INFERENCE: 502,
  DEPENDENCY_UNAVAILABLE: 503,
} as const

export function apiError(c: Context<ApiEnv>, code: keyof typeof statuses, detail?: number | { resetAt: string }) {
  const fields = typeof detail === 'number' ? { currentVersion: detail } : detail
  return c.json({ error: { code, requestId: c.var.requestId, ...fields } }, statuses[code])
}

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const checkOrigin: MiddlewareHandler<ApiEnv> = async (c, next) => {
  if (c.req.header('Origin') !== new URL(c.env.BETTER_AUTH_URL).origin) {
    return apiError(c, 'FORBIDDEN_ORIGIN')
  }
  await next()
}

function limitBody(limit: number): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    // Bound the bytes read even without a Content-Length header.
    const reader = c.req.raw.body?.getReader()
    if (reader) {
      const bytes = new Uint8Array(limit)
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (size + value.byteLength > limit) {
            void reader.cancel().catch(() => {})
            return apiError(c, 'TOO_LARGE')
          }
          bytes.set(value, size)
          size += value.byteLength
        }
      } catch {
        return apiError(c, 'VALIDATION')
      } finally {
        reader.releaseLock()
      }
      c.set('mutationBody', bytes.subarray(0, size))
    }
    await next()
  }
}

export const requireSession: MiddlewareHandler<ApiEnv> = async (c, next) => {
  // The Better Auth session endpoint handles refreshing the browser cookie.
  const session = await createAuth(c.env).api.getSession({
    headers: c.req.raw.headers,
    query: { disableRefresh: true },
  })
  // A tab can outlive the account in the shared cookie jar. This is a precondition,
  // never a source of identity: ownership still comes only from the session.
  const expectedUser = c.req.header('X-Inku-User')
  if (!session || (expectedUser !== undefined && expectedUser !== session.user.id)) {
    return apiError(c, 'UNAUTHENTICATED')
  }
  c.set('userId', session.user.id)
  await next()
}

export function mutation(limit = 16 * 1024) {
  return [checkOrigin, limitBody(limit), requireSession] as const
}

export function hasJsonType(c: Context<ApiEnv>) {
  return c.req.header('Content-Type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

export function readJsonObject(c: Context<ApiEnv>): Record<string, unknown> | undefined {
  if (!hasJsonType(c) || !c.var.mutationBody) return
  try {
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(c.var.mutationBody))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch {
    // Malformed JSON and invalid UTF-8 use the same validation response.
  }
}

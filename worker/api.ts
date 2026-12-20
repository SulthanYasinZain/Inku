import type { Context } from 'hono'
import type { AuthEnv } from './auth'

export type ApiEnv = {
  Bindings: AuthEnv
  Variables: { requestId: string; userId: string; mutationBody: Uint8Array }
}

const statuses = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  STORY_LIMIT: 409,
  TOO_LARGE: 413,
  DEPENDENCY_UNAVAILABLE: 503,
} as const

export function apiError(c: Context<ApiEnv>, code: keyof typeof statuses) {
  return c.json({ error: { code, requestId: c.var.requestId } }, statuses[code])
}

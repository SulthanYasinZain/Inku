import { dash } from '@better-auth/infra'
import { betterAuth } from 'better-auth'

export const AUTH_BASE_PATH = '/api/auth'

export type AuthEnv = Pick<Env, 'DB' | 'BETTER_AUTH_URL'> & {
  BETTER_AUTH_API_KEY?: string
  BETTER_AUTH_SECRET?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

function googleProvider(env: AuthEnv) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  if (clientId && clientSecret) return { clientId, clientSecret, accessType: 'online' as const }
}

export function isGoogleSignInConfigured(env: AuthEnv) {
  return Boolean(googleProvider(env))
}

export function createAuth(env: AuthEnv) {
  const secret = env.BETTER_AUTH_SECRET
  if (!env.DB || !secret?.trim() || !env.BETTER_AUTH_URL) {
    throw new Error('Missing auth configuration')
  }

  const google = googleProvider(env)
  const apiKey = env.BETTER_AUTH_API_KEY?.trim()

  return betterAuth({
    database: env.DB,
    baseURL: env.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    secret,
    plugins: apiKey ? [dash({ apiKey })] : [],
    socialProviders: google ? { google } : {},
    trustedOrigins: ['http://localhost:5173', 'https://inku.mavetro.tech'],
    account: { encryptOAuthTokens: true },
    advanced: {
      useSecureCookies: new URL(env.BETTER_AUTH_URL).protocol === 'https:',
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
  })
}

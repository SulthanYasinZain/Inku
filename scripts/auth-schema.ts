import { DatabaseSync } from 'node:sqlite'
import { betterAuth } from 'better-auth'

// Schema generation only. Never use these placeholders or SQLite in the Worker.
export const auth = betterAuth({
  database: new DatabaseSync(':memory:'),
  baseURL: 'http://localhost:5173',
  basePath: '/api/auth',
  secret: 'inku-schema-generation-only-not-a-runtime-secret',
  socialProviders: {
    google: { clientId: 'schema-only', clientSecret: 'schema-only', accessType: 'online' },
  },
  account: { encryptOAuthTokens: true },
  telemetry: { enabled: false },
})

import { Hono } from 'hono'
import { AUTH_BASE_PATH, createAuth, isGoogleSignInConfigured, type AuthEnv } from './auth'

type Session = Awaited<ReturnType<ReturnType<typeof createAuth>['api']['getSession']>>

const app = new Hono<{
  Bindings: AuthEnv
  Variables: { requestId: string; session: Session }
}>()

app.use('/api/*', async (c, next) => {
  c.set('requestId', crypto.randomUUID())
  await next()
  c.header('Cache-Control', 'private, no-store')
})

app.get('/api/health', (c) => c.json({ ok: true, service: 'inku' }))

app.all(`${AUTH_BASE_PATH}/*`, async (c) => {
  const response = await createAuth(c.env).handler(c.req.raw)
  if (response.status === 404 && !response.headers.get('Content-Type')?.includes('application/json')) {
    return c.notFound()
  }
  return response
})

app.use('/api/*', async (c, next) => {
  if (c.req.path !== '/api/health') {
    // Better Auth's client session endpoint handles refreshing the browser cookie.
    c.set('session', await createAuth(c.env).api.getSession({
      headers: c.req.raw.headers,
      query: { disableRefresh: true },
    }))
  }
  await next()
})

app.get('/api/auth-config', (c) => c.json({ googleConfigured: isGoogleSignInConfigured(c.env) }))

app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', requestId: c.var.requestId } }, 404))
app.onError((_error, c) =>
  c.json({ error: { code: 'DEPENDENCY_UNAVAILABLE', requestId: c.var.requestId } }, 503),
)

export default app

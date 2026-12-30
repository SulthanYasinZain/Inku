import { Hono } from 'hono'
import { continuationRoutes, type ContinuationProvider } from './ai/continue'
import extractionRoutes from './ai/extraction'
import { apiError, type ApiEnv } from './api'
import approveSuggestion from './approveSuggestion'
import { AUTH_BASE_PATH, createAuth, isGoogleSignInConfigured } from './auth'
import chapters from './chapters'
import chapterSummaries from './chapterSummaries'
import chapterVersions from './chapterVersions'
import deckLinks from './deckLinks'
import deckMentions from './deckMentions'
import decks from './decks'
import stories from './stories'
import volumeSummaries from './volumeSummaries'

export function createApp(provider?: ContinuationProvider) {
  const app = new Hono<ApiEnv>()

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

  app.get('/api/auth-config', (c) => c.json({ googleConfigured: isGoogleSignInConfigured(c.env) }))
  app.route('/', stories)
  app.route('/', chapters)
  app.route('/', chapterVersions)
  // Approve stays ahead of the generic deck entry routes so its literal
  // segment is never read as an entry id.
  app.route('/', approveSuggestion)
  app.route('/', decks)
  app.route('/', deckLinks)
  app.route('/', deckMentions)
  app.route('/', chapterSummaries)
  app.route('/', volumeSummaries)
  app.route('/', continuationRoutes(provider))
  app.route('/', extractionRoutes)

  app.notFound((c) => apiError(c, 'NOT_FOUND'))
  app.onError((_error, c) => apiError(c, 'DEPENDENCY_UNAVAILABLE'))
  return app
}

export default createApp()

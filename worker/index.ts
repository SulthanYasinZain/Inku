import { Hono } from 'hono'

const app = new Hono()

app.get('/api/health', (c) => c.json({ ok: true, service: 'inku' }))
app.notFound((c) => c.json({ error: { code: 'NOT_FOUND' } }, 404))

export default app

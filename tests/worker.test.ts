import { expect, it } from 'vitest'
import app from '../worker/index'

it('serves the health check and returns JSON for unknown API routes', async () => {
  const health = await app.request('/api/health')
  expect(health.status).toBe(200)
  expect(await health.json()).toEqual({ ok: true, service: 'inku' })

  const missing = await app.request('/api/missing')
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: { code: 'NOT_FOUND' } })
})

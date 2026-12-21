const accountLimit = 10
const globalLimit = 100
const dayMs = 86_400_000

export async function reserveDailyUsage(db: D1Database, userId: string, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10)
  const account = `u:${userId}`
  // The guard and both increments share one SQLite write statement. If either
  // key is capped, the SELECT yields no rows; concurrent writers cannot race a
  // separate read. The existing CHECK constraints remain a hard backstop.
  const { success, meta } = await db.prepare(`
    WITH keys(subject_key, cap) AS (VALUES (?2, ?3), ('global', ?4))
    INSERT INTO ai_usage_daily (day_utc, subject_key, request_count)
    SELECT ?1, subject_key, 1 FROM keys
    WHERE NOT EXISTS (
      SELECT 1 FROM keys k JOIN ai_usage_daily used USING (subject_key)
      WHERE used.day_utc = ?1 AND used.request_count >= k.cap
    )
    ON CONFLICT (day_utc, subject_key)
    DO UPDATE SET request_count = request_count + 1
  `).bind(day, account, accountLimit, globalLimit).run()
  if (success && meta.changes === 2) return
  if (!success || meta.changes !== 0) throw new Error('Daily quota reservation unavailable')

  // Read only after an intentional zero-row reservation, never to classify
  // unrelated D1 exceptions as a quota hit. Account wins if both are capped.
  const { success: readSucceeded, results } = await db.prepare(`
    SELECT subject_key, request_count FROM ai_usage_daily
    WHERE day_utc = ? AND subject_key IN (?, 'global')
  `).bind(day, account).all<{ subject_key: string; request_count: number }>()
  if (!readSucceeded) throw new Error('Daily quota reservation unavailable')
  const counts = new Map(results.map((row) => [row.subject_key, row.request_count]))
  const code = (counts.get(account) ?? 0) >= accountLimit ? 'AI_ACCOUNT_DAILY' as const
    : (counts.get('global') ?? 0) >= globalLimit ? 'AI_GLOBAL_DAILY' as const : null
  if (!code) throw new Error('Daily quota reservation unavailable')
  const reset = (Math.floor(now / dayMs) + 1) * dayMs
  return { code, resetAt: new Date(reset).toISOString(), retryAfter: Math.max(1, Math.ceil((reset - Date.now()) / 1000)) }
}

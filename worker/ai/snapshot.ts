import type { ContinueRequest } from '../../shared/contracts'

type Anchor = Pick<ContinueRequest, 'storyId' | 'volumeId' | 'chapterId' | 'chapterVersion'>

export type SnapshotRow = {
  role: 0 | 1 | 2
  id: string
  volumeId: string
  volumePosition: number
  position: number
  version: number
  schemaVersion: number
  contentJson: string | null
  omittedEarlier: number
}

const earlierKeys = `
  SELECT v.id AS volumeId, v.position AS volumePosition, c.position
  FROM volumes v CROSS JOIN chapters c
  WHERE v.story_id = (SELECT storyId FROM active)
    AND v.position <= (SELECT volumePosition FROM active)
    AND c.volume_id = v.id
    AND c.position <= CASE WHEN v.position = (SELECT volumePosition FROM active)
      THEN (SELECT position FROM active) - 1 ELSE 9223372036854775807 END
`

export async function readSnapshot(db: D1Database, anchor: Anchor, userId: string, includeContent: boolean) {
  // Both passes choose sources in one SQL snapshot. The first three earlier keys
  // are enough to find the opening and tell whether any chapters were skipped.
  const { results } = await db.prepare(`
    WITH active AS MATERIALIZED (
      SELECT s.id AS storyId, v.id AS volumeId, v.position AS volumePosition, c.position, c.version
      FROM chapters c JOIN volumes v ON c.volume_id = v.id JOIN stories s ON v.story_id = s.id
      WHERE s.user_id = ?1 AND s.id = ?2 AND v.id = ?3 AND c.id = ?4
    ), earliest AS MATERIALIZED (
      ${earlierKeys} ORDER BY v.position, c.position LIMIT 3
    ), previous AS MATERIALIZED (
      ${earlierKeys} ORDER BY v.position DESC, c.position DESC LIMIT 1
    ), opening AS (
      SELECT * FROM earliest ORDER BY volumePosition, position LIMIT 1
    ), sources AS MATERIALIZED (
      SELECT 0 AS role, volumeId, volumePosition, position FROM active
      UNION ALL SELECT 1, volumeId, volumePosition, position FROM previous
      UNION ALL SELECT 2, o.volumeId, o.volumePosition, o.position FROM opening o
        WHERE NOT EXISTS (SELECT 1 FROM previous p WHERE o.volumeId = p.volumeId AND o.position = p.position)
    )
    SELECT source.*, c.id, c.version, c.schema_version AS schemaVersion,
      ${includeContent ? 'CASE WHEN (SELECT version FROM active) = ?5 THEN c.content_json END' : 'NULL'} AS contentJson,
      (SELECT count(*) FROM earliest) > 2 AS omittedEarlier
    FROM sources source JOIN chapters c ON c.volume_id = source.volumeId AND c.position = source.position
    ORDER BY source.role
  `).bind(userId, anchor.storyId, anchor.volumeId, anchor.chapterId, ...(includeContent ? [anchor.chapterVersion] : []))
    .all<SnapshotRow>()
  return results
}

export function sameSnapshot(before: SnapshotRow[], after: SnapshotRow[]) {
  return before.length === after.length && before.every((a, i) => {
    const b = after[i]
    return a.role === b.role && a.id === b.id && a.volumeId === b.volumeId && a.volumePosition === b.volumePosition
      && a.position === b.position && a.version === b.version && a.schemaVersion === b.schemaVersion
      && a.omittedEarlier === b.omittedEarlier
  })
}

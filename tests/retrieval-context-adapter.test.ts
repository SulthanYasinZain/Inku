import { describe, expect, it } from 'vitest'
import { buildRetrievalContext } from '../worker/ai/retrievalContext'

const source = (id: string, text: string, stale = false) => ({
  id, version: 'v1', kind: 'chapter-summary' as const, text, stale,
})

describe('M26 Help me continue V2 retrieval adapter', () => {
  it('passes only current approved sources to the bounded selector', () => {
    const result = buildRetrievalContext({ language: 'en', currentText: 'Mara needs the ferry token', sources: [
      source('chapter:1:2', 'Mara kept the brass ferry token in her boot.'),
      source('chapter:1:1', 'This stale source mentions the ferry token.', true),
      source('deck:private', 'A deck note should never be trusted unless the caller explicitly maps it.'),
    ]})
    expect(result.sources.map((item) => item.id)).toEqual(['chapter:1:2'])
    expect(result.sources[0].version).toBe('v1')
  })

  it('abstains when no approved source matches instead of inventing context', () => {
    expect(buildRetrievalContext({ language: 'id', currentText: 'Sari menggambar awan', sources: [
      source('chapter:1:1', 'Mara waited beside the ferry.'),
    ]})).toEqual({ sources: [], partial: false, bytes: 2 })
  })

  it('keeps the existing serialized budget and stable order', () => {
    const result = buildRetrievalContext({ language: 'en', currentText: 'Mara', sources: Array.from({ length: 20 }, (_, i) => source(`summary:${i}`, `Mara ${'x'.repeat(900)}`)) })
    expect(result.bytes).toBeLessThanOrEqual(19_200)
    expect(result.partial).toBe(true)
    expect(result.sources[0].id).toBe('summary:0')
  })
})

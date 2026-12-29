import { describe, expect, it } from 'vitest'
import { selectRetrievedContext, type RetrievalSource } from '../shared/retrieval'

const source = (id: string, text: string, overrides: Partial<RetrievalSource> = {}): RetrievalSource => ({
  id, version: '1', kind: 'chapter-summary', text, stale: false, ...overrides,
})

describe('M25 bounded context selection', () => {
  it('prefers matching approved sources and excludes stale sources', () => {
    const result = selectRetrievedContext('brass ferry token boot', { sources: [
      source('stale', 'brass ferry token', { stale: true }),
      source('irrelevant', 'A quiet garden'),
      source('match', 'Mara hid the brass ferry token in her boot'),
    ] })
    expect(result.sources.map((x) => x.id)).toEqual(['match'])
  })

  it('keeps stable metadata and enforces the byte budget', () => {
    const result = selectRetrievedContext('Mara', {
      sources: Array.from({ length: 20 }, (_, i) => source('p' + i, 'Mara ' + 'x'.repeat(900))),
      maxSources: 20,
      maxBytes: 19200,
    })
    expect(result.sources.length).toBeGreaterThan(1)
    expect(result.bytes).toBeLessThanOrEqual(19200)
    expect(result.partial).toBe(true)
    expect(result.sources[0]).toMatchObject({ id: 'p0', version: '1', kind: 'chapter-summary' })
  })

  it('does not invent context for an unmatched query', () => {
    expect(selectRetrievedContext('unseen term', {
      sources: [source('a', 'Mara waits'), source('b', 'A ferry leaves')],
    })).toEqual({ sources: [], partial: false, bytes: 2 })
  })
})

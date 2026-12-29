
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  DECK_NAME_LIMIT,
  type DeckEntry,
} from '../shared/decks'
import { ContinuationError } from '../src/editor/continuation'
// The node test project has no jsx/DOM lib (see tsconfig.node.json); Vite
// transforms these .tsx modules at runtime and the app project typechecks
// the modules themselves, so only these two imports are suppressed here.
// @ts-expect-error -- .tsx import under a jsx-less test project
import type { ContinuationConfig } from '../src/editor/ContinuationReview'
import {
  EntityReview, candidateToDraft, entityReviewCopy, entityReviewIssue,
  parseApproveResponse, parseExtraction, type EntityCandidate,
  // @ts-expect-error -- .tsx import under a jsx-less test project
} from '../src/decks/EntityReview'
import { StoryApiError } from '../src/library/api'

const candidate: EntityCandidate = {
  kind: 'character', name: '  Mara ', summary: ' A cartographer ', quote: 'Mara waited by the harbor.',
}
const entry: DeckEntry = {
  id: 'd9428888-122b-4a18-ae35-a4132c2f39c0', storyId: 'story',
  kind: 'character', name: 'Mara', summary: 'A cartographer', details: {},
  version: 1, createdAt: 1000, updatedAt: 1000,
}

describe('parseExtraction', () => {
  it('normalizes the M20 version/partialContext shape for review', () => {
    expect(parseExtraction({ version: 3, partialContext: true, candidates: [candidate] }, 3)).toEqual({
      version: 3,
      partial: true,
      candidates: [{ ...candidate, name: 'Mara', summary: 'A cartographer' }],
    })
  })

  it('rejects the chapterVersion/partial spelling; only the M20 shape is accepted', () => {
    expect(() => parseExtraction({ chapterVersion: 2, partial: false, candidates: [] }, 2))
      .toThrow(expect.objectContaining({ issue: 'failed' }))
  })

  it('rejects a result bound to another chapter version as stale', () => {
    expect(() => parseExtraction({ version: 4, partialContext: false, candidates: [] }, 3))
      .toThrow(expect.objectContaining({ issue: 'stale' }))
  })

  it('rejects malformed, forged, or oversized results', () => {
    const valid = { version: 1, partialContext: false, candidates: [candidate] }
    for (const value of [
      null, [], 'result',
      { ...valid, extra: true },
      { version: 1, partialContext: false },
      { version: 0, partialContext: false, candidates: [] },
      { version: 1.5, partialContext: false, candidates: [] },
      { version: 1, partialContext: 'yes', candidates: [] },
      { ...valid, candidates: {} },
      { ...valid, candidates: [{ ...candidate, quote: 'forged', passageId: 'p1' }] },
      { ...valid, candidates: [{ ...candidate, kind: 'other' }] },
      { ...valid, candidates: [{ ...candidate, name: ' ' }] },
      { ...valid, candidates: [{ ...candidate, name: 'x'.repeat(DECK_NAME_LIMIT + 1) }] },
      { ...valid, candidates: [{ ...candidate, quote: '   ' }] },
      { ...valid, candidates: [{ ...candidate, quote: 'x'.repeat(4001) }] },
      { ...valid, candidates: [{ ...candidate, quote: 'bad \uD800' }] },
      { version: 1, partialContext: false, candidates: Array.from({ length: 6 }, () => candidate) },
    ]) {
      expect(() => parseExtraction(value, 1)).toThrow(expect.objectContaining({ issue: 'failed' }))
    }
    expect(candidateToDraft(candidate)).toEqual({
      kind: 'character', name: '  Mara ', summary: ' A cartographer ', details: {},
    })
  })
})

describe('parseApproveResponse', () => {
  it('distinguishes a created entry from an existing duplicate', () => {
    expect(parseApproveResponse({ entry }, 'story')).toEqual({ entry })
    expect(parseApproveResponse({ duplicate: entry }, 'story')).toEqual({ duplicate: entry })
  })

  it('rejects shapes that claim both outcomes or another story', () => {
    for (const value of [
      null, {}, { entry, duplicate: entry }, { created: entry },
      { entry: { ...entry, storyId: 'other-story' } },
      { entry: { ...entry, kind: 'other' } },
      { entry: { ...entry, details: { properties: 'Brass' } } },
      { entry: { ...entry, version: 0 } },
      { duplicate: { ...entry, name: '' } },
    ]) expect(parseApproveResponse(value, 'story')).toBeUndefined()
  })
})

describe('entityReviewIssue', () => {
  it('maps quota, session, stale, and provider failures without provider details', () => {
    expect(entityReviewIssue(new StoryApiError(401))).toBe('session')
    expect(entityReviewIssue(new StoryApiError(404))).toBe('missing')
    expect(entityReviewIssue(new StoryApiError(409))).toBe('stale')
    expect(entityReviewIssue(new StoryApiError(503))).toBe('unavailable')
    expect(entityReviewIssue(new StoryApiError(400))).toBe('invalid')
    expect(entityReviewIssue(new StoryApiError(429, 'AI_RATE_LIMIT'))).toBe('burst')
    expect(entityReviewIssue(new StoryApiError(429, 'AI_ACCOUNT_DAILY'))).toBe('personal')
    expect(entityReviewIssue(new StoryApiError(429, 'AI_GLOBAL_DAILY'))).toBe('global')
    expect(entityReviewIssue(new StoryApiError(429, 'AI_PROVIDER_EXHAUSTED'))).toBe('provider')
    expect(entityReviewIssue(new StoryApiError(429))).toBe('failed')
    expect(entityReviewIssue(new StoryApiError(502))).toBe('failed')
    expect(entityReviewIssue(new ContinuationError('sync'))).toBe('sync')
    expect(entityReviewIssue(new ContinuationError('offline'))).toBe('offline')
    expect(entityReviewIssue(new Error('boom'))).toBe('failed')
  })
})

describe('bilingual entity review copy', () => {
  const expectedIssues = [
    'burst', 'failed', 'global', 'invalid', 'missing', 'offline', 'personal',
    'provider', 'session', 'size', 'stale', 'sync', 'unavailable',
  ]

  it.each(['en', 'id'] as const)('keeps complete %s copy with consent and evidence wording', (language) => {
    const en = entityReviewCopy.en
    const localized = entityReviewCopy[language]
    expect(Object.keys(localized).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(localized.issues).sort()).toEqual(expectedIssues)
    for (const value of Object.values(localized.issues) as string[]) expect(value.trim()).not.toBe('')
    expect(localized.disclosure).toMatch(/Cloudflare Workers AI/)
    expect(localized.notes).toHaveLength(3)
    expect(localized.evidence).not.toBe('')
    expect(localized.partial).not.toBe('')
    expect(localized.duplicate('Mara')).toContain('Mara')
    expect(localized.summary(2, 1, 3)).toContain('2')
    expect(localized.savedNotice(1)).toContain('1')
  })

  it('describes saved-only extraction and the no-overwrite rule in both languages', () => {
    expect(entityReviewCopy.en.disclosure).toMatch(/first saves this chapter.*saved chapter text/)
    expect(entityReviewCopy.en.notes[1]).toMatch(/not changed until you approve/)
    expect(entityReviewCopy.en.duplicate('Mara')).toMatch(/not overwritten.*rename/)
    expect(entityReviewCopy.id.disclosure).toMatch(/menyimpan bab ini.*teks bab tersimpan ke Cloudflare Workers AI/)
    expect(entityReviewCopy.id.notes[1]).toMatch(/tidak berubah sampai kamu menyetujui/)
    expect(entityReviewCopy.id.duplicate('Mara')).toMatch(/tidak ditimpa.*ubah nama/)
    expect(entityReviewCopy.id.issues.stale).toMatch(/berubah.*Suntinganmu.*tetap ada/)
    expect(entityReviewCopy.en.issues.stale).toMatch(/has changed.*preserved/)
  })
})

function fakeConfig(language: 'en' | 'id'): ContinuationConfig {
  const sync = {
    chapterId: 'chapter',
    state: { offline: false, dirty: false, backedUp: true, saving: false, storageFailed: false },
    continuationSnapshot: { editSeq: 0, acknowledgedEditSeq: 0, version: 1, available: true },
    flush: vi.fn(async () => true),
    watchContinuation: () => () => {},
  }
  return {
    sync: sync as unknown as ContinuationConfig['sync'],
    userId: 'writer', sessionId: 'session', storyId: 'story', volumeId: 'volume',
    language, post: vi.fn(), read: vi.fn(), isCurrent: () => true, volumeTitle: () => undefined,
  }
}

describe('EntityReview trigger', () => {
  it.each([
    ['en', 'Review entities'],
    ['id', 'Tinjau entitas'],
  ] as const)('renders the %s trigger without requesting anything', (language, label) => {
    const request = vi.fn(async () => ({}))
    const markup = renderToStaticMarkup(createElement(EntityReview, {
      config: fakeConfig(language), request, locked: false,
    }))
    expect(markup).toContain(label)
    expect(markup).toContain('aria-haspopup="dialog"')
    expect(request).not.toHaveBeenCalled()
  })

  it('disables the trigger while locked', () => {
    const markup = renderToStaticMarkup(createElement(EntityReview, {
      config: fakeConfig('en'), request: vi.fn(), locked: true,
    }))
    expect(markup).toContain('disabled=""')
  })
})

describe('EntityReview source guarantees', () => {
  const source = readFileSync('src/decks/EntityReview.tsx', 'utf8')

  it('extracts only from the explicit click handler, after a synced-save guard', () => {
    expect(source.match(/\/api\/ai\/extract/g)).toHaveLength(1)
    expect(source).toMatch(/async function extract\(\)[\s\S]*sync\.flush\(\)/)
    expect(source).toMatch(/requireEdition\(sync, editSeq, version\)/)
    expect(source).not.toMatch(/useEffect\(/)
  })

  it('approves through the version-bound endpoint and preserves drafts on duplicate', () => {
    expect(source).toContain('/deck/approve')
    expect(source).toContain('chapterVersion: captured.version')
    expect(source).toMatch(/status: 'duplicate'/)
    expect(source).toMatch(/not overwritten|tidak ditimpa/)
  })

  it('never writes to the manuscript', () => {
    expect(source).not.toMatch(/method: 'PUT'/)
    expect(source).not.toMatch(/method: 'PATCH'/)
    expect(source).not.toMatch(/editor\./)
  })
})

import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// The node test project has no jsx/DOM lib (see tsconfig.node.json); Vite
// transforms these .tsx modules at runtime and the app project typechecks
// the modules themselves, so only these two imports are suppressed here.
// @ts-expect-error -- .tsx import under a jsx-less test project
import type { ContinuationConfig } from '../src/editor/ContinuationReview'
// @ts-expect-error -- .tsx import under a jsx-less test project
import { SUMMARY_LIMIT, SummaryEditor, readSummaryProposal, readSummaryState, summaryEditorCopy } from '../src/decks/SummaryEditor'
import { languages, type Language } from '../src/i18n'
import type { requestStoryApi } from '../src/library/api'

const sync = {
  chapterId: 'chapter-1',
  state: { offline: false, dirty: false, saving: false, backedUp: true, storageFailed: false, issue: undefined },
  continuationSnapshot: { editSeq: 0, acknowledgedEditSeq: 0, version: 1, available: true },
  watchContinuation: () => () => {},
  flush: async () => true,
} as unknown as ContinuationConfig['sync']

function config(language: Language): ContinuationConfig {
  return {
    sync,
    userId: 'writer',
    sessionId: 'session',
    storyId: 'story',
    volumeId: 'volume-1',
    language,
    post: async () => null,
    read: async () => null,
    isCurrent: () => true,
    volumeTitle: () => undefined,
  }
}

function render(language: Language, kind: 'chapter' | 'volume', locked = false) {
  return renderToStaticMarkup(createElement(SummaryEditor, {
    kind,
    config: config(language),
    request: (async <T,>() => null as unknown as T) as <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>,
    locked,
  }))
}

const titles = {
  en: { chapter: 'Chapter summary', volume: 'Volume summary' },
  id: { chapter: 'Ringkasan bab', volume: 'Ringkasan volume' },
} as const

describe('summary editor trigger', () => {
  it.each(languages.flatMap((language) => (['chapter', 'volume'] as const).map((kind) => [language, kind] as const)))(
    'renders only the quiet %s %s button while closed',
    (language, kind) => {
      const markup = render(language, kind)

      expect(markup).toContain(`>${titles[language][kind]}</button>`)
      expect(markup).toContain('aria-haspopup="dialog"')
      expect(markup).toContain('aria-expanded="false"')
      expect(markup).not.toContain('<dialog')
      expect(markup).not.toContain(summaryEditorCopy[language].draft)
      expect(markup).not.toContain(summaryEditorCopy[language].save)
    },
  )

  it('disables the trigger while locked in both languages', () => {
    for (const language of languages) {
      expect(render(language, 'chapter', true)).toContain('disabled=""')
      expect(render(language, 'volume', true)).toContain('disabled=""')
      expect(render(language, 'chapter')).not.toContain('disabled=""')
    }
  })
})

describe('summary editor copy', () => {
  it('keeps every label and issue complete in both languages', () => {
    const keys = Object.keys(summaryEditorCopy.en).sort()
    const issueKeys = Object.keys(summaryEditorCopy.en.issues).sort()
    for (const language of languages) {
      expect(Object.keys(summaryEditorCopy[language]).sort()).toEqual(keys)
      expect(Object.keys(summaryEditorCopy[language].issues).sort()).toEqual(issueKeys)
      for (const value of Object.values(summaryEditorCopy[language])) {
        if (typeof value === 'string') expect(value.trim()).not.toBe('')
      }
      for (const value of Object.values(summaryEditorCopy[language].issues)) {
        if (typeof value === 'string') expect(value.trim()).not.toBe('')
      }
    }
    expect(summaryEditorCopy.en.coverage(2, 5)).toBe('Based on 2 of 5 saved chapter summaries.')
    expect(summaryEditorCopy.id.coverage(2, 5)).toBe('Berdasarkan 2 dari 5 ringkasan bab tersimpan.')
    expect(summaryEditorCopy.en.tooLong('1,500')).toBe('Use no more than 1,500 characters.')
    expect(summaryEditorCopy.id.tooLong('1.500')).toBe('Gunakan paling banyak 1.500 karakter.')
  })

  it('names the core actions in both languages', () => {
    expect([
      summaryEditorCopy.en.draft, summaryEditorCopy.en.save, summaryEditorCopy.en.approveDraft,
      summaryEditorCopy.en.rejectDraft, summaryEditorCopy.en.clear, summaryEditorCopy.en.discard,
      summaryEditorCopy.en.keepEditing, summaryEditorCopy.en.close, summaryEditorCopy.en.retry,
      summaryEditorCopy.en.reload,
    ]).toEqual([
      'Draft with AI', 'Save summary', 'Save draft as summary', 'Reject draft', 'Clear summary',
      'Discard changes', 'Keep editing', 'Close', 'Try again', 'Reload saved summary',
    ])
    expect([
      summaryEditorCopy.id.draft, summaryEditorCopy.id.save, summaryEditorCopy.id.approveDraft,
      summaryEditorCopy.id.rejectDraft, summaryEditorCopy.id.clear, summaryEditorCopy.id.discard,
      summaryEditorCopy.id.keepEditing, summaryEditorCopy.id.close, summaryEditorCopy.id.retry,
      summaryEditorCopy.id.reload,
    ]).toEqual([
      'Buat draf dengan AI', 'Simpan ringkasan', 'Simpan draf sebagai ringkasan', 'Tolak draf',
      'Kosongkan ringkasan', 'Buang perubahan', 'Tetap menyunting', 'Tutup', 'Coba lagi',
      'Muat ulang ringkasan tersimpan',
    ])
  })

  it('discloses the chapter and volume AI sources, quota, and manual approval', () => {
    expect(summaryEditorCopy.en.chapterDisclosure).toMatch(/optional.*bounded excerpts from the saved chapter.*Cloudflare Workers AI.*daily AI allowance.*not saved until/)
    expect(summaryEditorCopy.en.volumeDisclosure).toMatch(/optional.*only the saved chapter summaries in this volume.*Cloudflare Workers AI.*daily AI allowance.*not saved until/)
    expect(summaryEditorCopy.id.chapterDisclosure).toMatch(/opsional.*cuplikan terbatas dari bab tersimpan.*Cloudflare Workers AI.*jatah AI harianmu.*tidak disimpan sampai/)
    expect(summaryEditorCopy.id.volumeDisclosure).toMatch(/opsional.*hanya memakai ringkasan bab tersimpan dalam volume ini.*Cloudflare Workers AI.*jatah AI harianmu.*tidak disimpan sampai/)
  })

  it('warns about outdated sources and preserves text on sync and conflict issues', () => {
    expect(summaryEditorCopy.en.chapterStale).toMatch(/outdated because the chapter has changed/)
    expect(summaryEditorCopy.en.volumeStale).toMatch(/outdated because the saved chapter summaries.*have changed/)
    expect(summaryEditorCopy.id.chapterStale).toMatch(/kedaluwarsa karena bab berubah/)
    expect(summaryEditorCopy.id.volumeStale).toMatch(/kedaluwarsa karena ringkasan bab tersimpan.*berubah/)
    for (const phrase of ['offline', 'session', 'stale', 'sync', 'conflict', 'missing'] as const) {
      expect(summaryEditorCopy.en.issues[phrase]).toMatch(/still here/)
      expect(summaryEditorCopy.id.issues[phrase]).toMatch(/masih ada di sini/)
    }
    expect(summaryEditorCopy.en.issues.quota).toMatch(/AI limit for today/)
    expect(summaryEditorCopy.id.issues.quota).toMatch(/Batas AI hari ini/)
    expect(summaryEditorCopy.en.clearConfirm).toMatch(/only after you confirm.*manuscript will not change/)
    expect(summaryEditorCopy.id.clearConfirm).toMatch(/hanya setelah kamu mengonfirmasi.*naskah tidak akan berubah/)
  })
})

describe('summary response validation', () => {
  const state = { version: 2, text: 'A saved summary.', source: 'source-1', stale: false, included: 1, total: 1 }
  const proposal = { version: 2, source: 'source-1', text: 'A draft summary.', partial: true, included: 1, total: 3 }

  it('accepts well-formed saved summaries and AI drafts at the character limit', () => {
    expect(SUMMARY_LIMIT).toBe(1500)
    expect(readSummaryState(state)).toEqual(state)
    expect(readSummaryProposal(proposal)).toEqual(proposal)
    const atLimit = '🌙'.repeat(SUMMARY_LIMIT)
    expect(readSummaryState({ ...state, text: atLimit }).text).toBe(atLimit)
    expect(readSummaryProposal({ ...proposal, text: atLimit }).text).toBe(atLimit)
  })

  it('rejects malformed, mistyped, or over-limit responses', () => {
    for (const bad of [
      null, [], 'summary', {},
      { ...state, version: -1 }, { ...state, version: 1.5 }, { ...state, version: '2' },
      { ...state, text: 'x'.repeat(SUMMARY_LIMIT + 1) },
      { ...state, text: '🌙'.repeat(SUMMARY_LIMIT + 1) },
      { ...state, source: 1 }, { ...state, source: 'has space' }, { ...state, stale: 'no' },
      { ...state, text: `bad${String.fromCharCode(0xd800)}` }, { ...state, text: 'bad\0text' },
      { ...state, included: -1 }, { ...state, total: 1.5 },
    ]) expect(() => readSummaryState(bad)).toThrow('Invalid summary response')

    for (const bad of [
      null, [], 'draft', {},
      { ...proposal, version: NaN }, { ...proposal, source: null }, { ...proposal, source: '' },
      { ...proposal, text: 'x'.repeat(SUMMARY_LIMIT + 1) },
      { ...proposal, partial: 'yes' }, { ...proposal, included: '1' }, { ...proposal, total: -1 },
    ]) expect(() => readSummaryProposal(bad)).toThrow('Invalid summary draft')
  })
})

describe('summary editor request contract', () => {
  const source = readFileSync('src/decks/SummaryEditor.tsx', 'utf8')

  it('uses the chapter and volume summary paths with GET, POST draft, and PUT approval', () => {
    expect(source).toContain('/api/chapters/${encodeURIComponent(sync.chapterId)}/summary')
    expect(source).toContain('/api/volumes/${encodeURIComponent(volumeId)}/summary')
    expect(source).toContain("body: { version: expected.version, source: expected.source, language }")
    expect(source).toContain("body: { version: expected.version, source: expected.source, text: nextText }")
    expect(source).toContain("method: 'POST'")
    expect(source).toContain("method: 'PUT'")
    expect(source).toContain("cache: 'no-store'")
  })

  it('guards clean chapter sync, abort signals, session changes, and dialog keys', () => {
    expect(source).toContain('sync.flush()')
    expect(source).toContain('watchContinuation')
    expect(source).toContain('AbortSignal.any')
    expect(source).toContain('beforeunload')
    expect(source).toContain('<EditorDialog')
    expect(source).toContain('returnFocus')
    expect(source).toContain("event.key.toLowerCase() === 's'")
  })
})
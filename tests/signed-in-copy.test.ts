import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { STORY_COVER_COLORS } from '../shared/contracts'
import { DECK_DETAIL_LIMIT, DECK_FIELDS, DECK_KINDS, DECK_NAME_LIMIT, DECK_SUMMARY_LIMIT } from '../shared/decks'
import { DeckProfile, deckKinds } from '../src/decks/DeckProfile'
import { continuationCopy } from '../src/editor/continuationCopy'
import { editorCopy } from '../src/editor/copy'
import { ExportActions, exportCopy } from '../src/editor/ExportActions'
import { languages } from '../src/i18n'
import { coverColorNames, libraryCopy } from '../src/library/copy'

const catalogs = {
  library: libraryCopy,
  covers: coverColorNames,
  editor: editorCopy,
  export: exportCopy,
  continuation: continuationCopy,
  continuationIssues: { id: continuationCopy.id.issues, en: continuationCopy.en.issues },
}

describe('signed-in copy', () => {
  it.each(Object.entries(catalogs))('keeps %s copy complete in both locales', (_, catalog) => {
    const keys = Object.keys(catalog.en).sort()
    for (const language of languages) {
      expect(Object.keys(catalog[language]).sort()).toEqual(keys)
      for (const value of Object.values(catalog[language])) {
        if (typeof value === 'string') expect(value.trim()).not.toBe('')
      }
    }
  })

  it('localizes the capacity, counts, headings and all cover options', () => {
    expect(libraryCopy.id.capacity(3, 5)).toBe('3 dari 5 cerita')
    expect(libraryCopy.en.capacity(3, 5)).toBe('3 of 5 stories')
    expect(libraryCopy.id.chapterCount(2)).toBe('2 bab')
    expect(libraryCopy.en.chapterCount(1)).toBe('1 chapter')
    expect(libraryCopy.en.chapterCount(2)).toBe('2 chapters')
    expect(editorCopy.id.heading(2)).toBe('Judul tingkat 2')
    expect(editorCopy.en.heading(2)).toBe('Heading 2')
    for (const language of languages) {
      expect(Object.keys(coverColorNames[language]).sort()).toEqual([...STORY_COVER_COLORS].sort())
    }
  })

  it('distinguishes permanent story deletion from manuscript-only export in both locales', () => {
    expect(libraryCopy.id.atCapacity).toMatch(/Ekspor hanya menyimpan naskah yang sudah tersinkron, bukan Katalog cerita/)
    expect(libraryCopy.en.atCapacity).toMatch(/An export keeps only the synced manuscript, not the Story deck/)
    expect(libraryCopy.id.deleteWarning).toMatch(/dihapus permanen.*volume, bab, serta entri, hubungan, tautan ke teks bab, dan kutipan tersimpan di Katalog cerita/)
    expect(libraryCopy.en.deleteWarning).toMatch(/permanently deletes.*volumes, chapters, and Story deck entries, relationships, passage links, and saved quotes/)
    expect(exportCopy.id.savedNote).toMatch(/TXT, EPUB, dan DOCX hanya berisi naskah.*Catatan, hubungan, tautan ke teks bab, dan kutipan tersimpan di Katalog cerita tidak disertakan.*draf yang belum tersinkron dan salinan konflik.*EPUB dan DOCX mempertahankan judul, penekanan, dan baris baru/)
    expect(exportCopy.en.savedNote).toMatch(/TXT, EPUB, and DOCX contain only the manuscript.*exclude Story deck notes, relationships, passage links, and saved quotes.*unsynced drafts and conflict copies.*EPUB and DOCX preserve headings, emphasis, and line breaks/)
  })

  it.each(languages)('renders the export format selector with EPUB selected in %s', (language) => {
    const markup = renderToStaticMarkup(createElement(ExportActions, {
      storyId: 'story-1',
      text: exportCopy[language],
      descriptionId: 'story-export-description',
      cancelText: 'Cancel',
      onClose: () => {},
      read: async () => ({}),
    }))
    const copy = exportCopy[language]
    expect(markup).toContain(copy.savedNote)
    expect(markup).toContain(copy.formatLegend)
    for (const label of Object.values(copy.formats)) expect(markup).toContain(label)
    expect(markup).toMatch(/checked=""[^>]*value="epub"/)
    expect(markup).not.toMatch(/checked=""[^>]*value="(?:txt|docx)"/)
  })

  it('names the optional provider processing and the privacy link destination in each locale', () => {
    expect(continuationCopy.id.disclosure).toMatch(/opsional.*kutipan.*tersimpan.*Cloudflare Workers AI/)
    expect(continuationCopy.en.disclosure).toMatch(/optional.*excerpts.*saved story.*Cloudflare Workers AI/)
    expect(continuationCopy.id.privacyNewTab).toBe(`${libraryCopy.id.privacy} (dibuka di tab baru)`)
    expect(continuationCopy.en.privacyNewTab).toBe(`${libraryCopy.en.privacy} (opens in a new tab)`)
  })
})

describe('deck profile copy and fields', () => {
  const labels = {
    id: {
      common: ['Nama', 'Ringkasan (opsional)'],
      character: ['Nama lain', 'Penampilan', 'Kepribadian', 'Motivasi', 'Hubungan'],
      item: ['Ciri dan fungsi', 'Kepemilikan', 'Makna'],
      location: ['Deskripsi', 'Tempat dan peristiwa terkait'],
    },
    en: {
      common: ['Name', 'Summary (optional)'],
      character: ['Other names', 'Appearance', 'Personality', 'Motivations', 'Relationships'],
      item: ['Properties', 'Ownership', 'Significance'],
      location: ['Description', 'Related places and events'],
    },
  }

  it.each(languages)('renders only the matching labeled fields and preserves values in %s', (language) => {
    expect(Object.keys(deckKinds[language]).sort()).toEqual([...DECK_KINDS].sort())
    const details = Object.fromEntries(DECK_KINDS.flatMap((kind) =>
      DECK_FIELDS[kind].map((field) => [field, `Saved ${field}`] as const),
    ))

    for (const kind of DECK_KINDS) {
      for (const key of ['singular', 'plural', 'add', 'empty'] as const) {
        expect(deckKinds[language][kind][key].trim()).not.toBe('')
      }
      const markup = renderToStaticMarkup(createElement(DeckProfile, {
        language,
        value: { kind, name: '<b>Rani & Jo</b>', summary: 'Saved summary', details },
        onChange: () => {},
        disabled: false,
      }))
      const fields = [...markup.matchAll(/<label for="([^"]+)"[^>]*>([^<]+)<\/label>/g)]
      const controls = [...markup.matchAll(/<(?:input|textarea) id="([^"]+)"[^>]*>/g)]
      const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1])
      expect(fields.map((match) => match[2])).toEqual([...labels[language].common, ...labels[language][kind]])
      expect(controls.map((match) => match[1])).toEqual(fields.map((match) => match[1]))
      expect(new Set(ids).size).toBe(ids.length)

      expect(controls[0][0]).toContain('value="&lt;b&gt;Rani &amp; Jo&lt;/b&gt;"')
      expect(markup).not.toContain('<b>')
      expect(markup).toContain('>Saved summary</textarea>')
      const savedDetails = [...markup.matchAll(/>(Saved \w+)<\/textarea>/g)].slice(1).map((match) => match[1])
      expect(savedDetails).toEqual(DECK_FIELDS[kind].map((field) => `Saved ${field}`))
    }
  })

  it.each(languages)('reports over-limit Unicode values without truncating them in %s', (language) => {
    const render = (extra: number) => {
      const name = '🌙'.repeat(DECK_NAME_LIMIT + extra)
      const summary = 's'.repeat(DECK_SUMMARY_LIMIT + extra)
      const description = 'd'.repeat(DECK_DETAIL_LIMIT + extra)
      const markup = renderToStaticMarkup(createElement(DeckProfile, {
        language,
        value: { kind: 'location', name, summary, details: { description } },
        onChange: () => {},
        disabled: false,
      }))
      return { markup, name, summary, description }
    }

    expect(render(0).markup).not.toContain('aria-invalid')
    const { markup, name, summary, description } = render(1)
    expect(markup.match(/aria-invalid="true"/g)).toHaveLength(3)
    for (const limit of [DECK_NAME_LIMIT, DECK_SUMMARY_LIMIT, DECK_DETAIL_LIMIT]) {
      expect(markup).toContain(language === 'en' ? `Use no more than ${limit} characters.` : `Gunakan paling banyak ${limit} karakter.`)
    }
    expect(markup).toContain(`value="${name}"`)
    expect(markup).toContain(`>${summary}</textarea>`)
    expect(markup).toContain(`>${description}</textarea>`)
  })
})

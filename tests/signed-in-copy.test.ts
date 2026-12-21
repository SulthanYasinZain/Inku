import { describe, expect, it } from 'vitest'
import { STORY_COVER_COLORS } from '../shared/contracts'
import { continuationCopy } from '../src/editor/continuationCopy'
import { editorCopy } from '../src/editor/copy'
import { exportCopy } from '../src/editor/ExportActions'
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

  it('names the optional provider processing and the privacy link destination in each locale', () => {
    expect(continuationCopy.id.disclosure).toMatch(/opsional.*kutipan.*tersimpan.*Cloudflare Workers AI/)
    expect(continuationCopy.en.disclosure).toMatch(/optional.*excerpts.*saved story.*Cloudflare Workers AI/)
    expect(continuationCopy.id.privacyNewTab).toBe(`${libraryCopy.id.privacy} (dibuka di tab baru)`)
    expect(continuationCopy.en.privacyNewTab).toBe(`${libraryCopy.en.privacy} (opens in a new tab)`)
  })
})

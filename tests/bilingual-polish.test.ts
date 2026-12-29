import { describe, expect, it } from 'vitest'
// @ts-expect-error Vitest transforms this TSX module; the node project has no JSX option.
import { entityReviewCopy } from '../src/decks/EntityReview'
// @ts-expect-error Vitest transforms this TSX module; the node project has no JSX option.
import { summaryEditorCopy } from '../src/decks/SummaryEditor'

function shape(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return typeof value
  if (Array.isArray(value)) return value.map(shape)
  return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([key, child]) => [key, shape(child)]))
}
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') return []
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

describe('M30 bilingual knowledge UI polish', () => {
  it('keeps entity and summary catalogs structurally parallel', () => {
    expect(shape(entityReviewCopy.id)).toEqual(shape(entityReviewCopy.en))
    expect(shape(summaryEditorCopy.id)).toEqual(shape(summaryEditorCopy.en))
  })

  it('keeps both new surfaces populated and Indonesian copy localized', () => {
    for (const catalog of [entityReviewCopy, summaryEditorCopy]) {
      expect(strings(catalog.en).every((value) => value.trim())).toBe(true)
      expect(strings(catalog.id).every((value) => value.trim())).toBe(true)
      expect(strings(catalog.id).join(' ')).not.toMatch(/Could not|Your |Review |Save |Close /)
    }
    expect(entityReviewCopy.id.trigger).toBe('Tinjau entitas')
    expect(summaryEditorCopy.id.chapterTitle).toBe('Ringkasan bab')
    expect(summaryEditorCopy.id.volumeTitle).toBe('Ringkasan volume')
  })

  it('keeps the explicit writer-control promises in both languages', () => {
    expect(entityReviewCopy.en.disclosure).toMatch(/shared daily AI quota/)
    expect(entityReviewCopy.id.disclosure).toMatch(/kuota AI harian bersama/)
    expect(entityReviewCopy.en.notes.join(' ')).toMatch(/Nothing is added.*until you approve/)
    expect(entityReviewCopy.id.notes.join(' ')).toMatch(/Tidak ada yang ditambahkan.*sampai kamu menyetujui/)
    expect(summaryEditorCopy.en.hint).toMatch(/does not change the manuscript/)
    expect(summaryEditorCopy.id.hint).toMatch(/tidak mengubah naskah/)
  })
})

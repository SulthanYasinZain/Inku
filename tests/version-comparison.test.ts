import { describe, expect, it } from 'vitest'
import type { ProseDocument } from '../shared/document'
import { compareChapterVersions, readableBlocks } from '../shared/versionComparison'

const doc = (...blocks: ProseDocument['content']): ProseDocument => ({ type: 'doc', content: blocks })
const p = (text: string): ProseDocument['content'][number] => ({
  type: 'paragraph', content: text ? [{ type: 'text', text }] : [],
})
const h = (level: 1 | 2 | 3, text: string): ProseDocument['content'][number] => ({
  type: 'heading', attrs: { level }, content: text ? [{ type: 'text', text }] : [],
})

describe('M41 readable version comparison', () => {
  it('flattens headings, paragraphs, marks and hard breaks into readable blocks', () => {
    const content = doc(
      h(2, 'Harbor'),
      { type: 'paragraph', content: [
        { type: 'text', text: 'Mara', marks: [{ type: 'bold' }] },
        { type: 'hardBreak' },
        { type: 'text', text: 'waited.' },
      ] },
      p(''),
    )
    expect(readableBlocks(content)).toEqual([
      { kind: 'heading', level: 2, text: 'Harbor' },
      { kind: 'paragraph', level: null, text: 'Mara\nwaited.' },
      { kind: 'paragraph', level: null, text: '' },
    ])
  })

  it('pairs replacements, keeps additions/removals and leaves unchanged blocks in order', () => {
    const before = doc(h(1, 'Opening'), p('Mara waited.'), p('The tide turned.'), p('Old ending.'))
    const after = doc(h(1, 'Opening'), p('Mara waited by the harbor.'), p('The tide turned.'), p('New ending.'), p('Epilogue.'))
    expect(compareChapterVersions(before, after)).toEqual([
      { kind: 'unchanged', block: { kind: 'heading', level: 1, text: 'Opening' } },
      {
        kind: 'changed',
        before: { kind: 'paragraph', level: null, text: 'Mara waited.' },
        after: { kind: 'paragraph', level: null, text: 'Mara waited by the harbor.' },
      },
      { kind: 'unchanged', block: { kind: 'paragraph', level: null, text: 'The tide turned.' } },
      {
        kind: 'changed',
        before: { kind: 'paragraph', level: null, text: 'Old ending.' },
        after: { kind: 'paragraph', level: null, text: 'New ending.' },
      },
      { kind: 'added', block: { kind: 'paragraph', level: null, text: 'Epilogue.' } },
    ])
  })

  it('reports pure additions and removals and handles empty documents', () => {
    const base = doc(p('One.'), p('Two.'))
    expect(compareChapterVersions(doc(), base)).toEqual([
      { kind: 'added', block: { kind: 'paragraph', level: null, text: 'One.' } },
      { kind: 'added', block: { kind: 'paragraph', level: null, text: 'Two.' } },
    ])
    expect(compareChapterVersions(doc(), doc())).toEqual([])
    expect(compareChapterVersions(base, doc(p('One.')))).toEqual([
      { kind: 'unchanged', block: { kind: 'paragraph', level: null, text: 'One.' } },
      { kind: 'removed', block: { kind: 'paragraph', level: null, text: 'Two.' } },
    ])
  })

  it('does not mutate inputs and handles large replacement fallback deterministically', () => {
    const before = doc(...Array.from({ length: 1001 }, (_, i) => p('Old ' + i)))
    const after = doc(...Array.from({ length: 1001 }, (_, i) => p('New ' + i)))
    const snapshot = JSON.stringify(before)
    const first = compareChapterVersions(before, after)
    const second = compareChapterVersions(before, after)
    expect(first).toEqual(second)
    expect(first).toHaveLength(1001)
    expect(first.every((row) => row.kind === 'changed')).toBe(true)
    expect(JSON.stringify(before)).toBe(snapshot)
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { ProseDocument } from '../shared/document'
import { MENTION_LIMIT, mentionQuote, parseMentionInput } from '../shared/mentions'

const range = { startBlock: 0, startOffset: 0, endBlock: 0, endOffset: 1 }
const input = {
  ...range,
  volumeId: 'd9428888-122b-4a18-ae35-a4132c2f39c0',
  chapterId: '2a6da964-85f5-41c7-8a56-0b9ee77ac745',
  chapterVersion: 1,
}

function prose(text: string): ProseDocument {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

describe('parseMentionInput', () => {
  it('accepts exact JSON inputs and ordered cross-block ranges', () => {
    expect(parseMentionInput(JSON.parse(JSON.stringify(input)))).toEqual(input)
    const crossBlock = { ...input, chapterVersion: Number.MAX_SAFE_INTEGER, startOffset: 5, endBlock: 1, endOffset: 0 }
    expect(parseMentionInput(crossBlock)).toEqual(crossBlock)
  })

  it('rejects missing or extra keys, including a forged quote', () => {
    for (const key of Object.keys(input)) {
      expect(parseMentionInput(Object.fromEntries(Object.entries(input).filter(([field]) => field !== key))))
        .toBeUndefined()
    }
    const getter = vi.fn(() => input.volumeId)
    for (const value of [
      null, [], 'input', { ...input, quote: 'forged' }, { ...input, [Symbol()]: true },
      Object.assign(Object.create(null), input), Object.create(input),
      Object.defineProperty({ ...input }, 'volumeId', { get: getter }),
      Object.defineProperty({ ...input }, 'volumeId', { enumerable: false }),
      Object.defineProperty({ ...input }, 'quote', { value: 'forged' }),
    ]) expect(parseMentionInput(value)).toBeUndefined()
    expect(getter).not.toHaveBeenCalled()
  })

  it('rejects invalid identifiers, versions and coordinates', () => {
    for (const value of [
      { ...input, volumeId: input.volumeId + '\n' }, { ...input, chapterId: 'not-a-uuid' },
      { ...input, startBlock: 1 }, { ...input, startOffset: 2 }, { ...input, endOffset: 0 },
    ]) expect(parseMentionInput(value)).toBeUndefined()
    for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      for (const key of ['chapterVersion', ...Object.keys(range)]) {
        expect(parseMentionInput({ ...input, [key]: value })).toBeUndefined()
      }
    }
    expect(parseMentionInput({ ...input, chapterVersion: 0 })).toBeUndefined()
  })
})

describe('mentionQuote', () => {
  it('preserves whitespace, ignores marks, and joins hard breaks and blocks', () => {
    const doc: ProseDocument = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [
        { type: 'text', text: '# Title', marks: [{ type: 'bold' }] },
        { type: 'hardBreak' },
        { type: 'text', text: ' line', marks: [{ type: 'italic' }] },
      ] },
      { type: 'paragraph' },
      { type: 'heading', attrs: { level: 3 }, content: [] },
      { type: 'paragraph', content: [{ type: 'text', text: 'end !' }] },
    ] }
    expect(mentionQuote(doc, { ...range, startOffset: 1, endBlock: 3, endOffset: 4 }))
      .toBe(' Title\n line\n\n\nend ')
    expect(mentionQuote(doc, { ...range, startBlock: 2, endBlock: 3, endOffset: 3 })).toBe('\nend')
    expect(mentionQuote(doc, { ...range, endBlock: 1, endOffset: 0 })).toBe('# Title\n line\n')
  })

  it('rejects reversed, empty and out-of-bounds selections', () => {
    const doc = prose('ab')
    for (const badRange of [
      { ...range, startBlock: 1 }, { ...range, endBlock: 1 }, { ...range, endOffset: 3 },
      { ...range, startOffset: 2 }, { ...range, endOffset: 0 }, { ...range, startOffset: -1 },
      { ...range, endOffset: 1.5 }, { ...range, endBlock: Number.MAX_SAFE_INTEGER },
    ]) expect(mentionQuote(doc, badRange)).toBeUndefined()
    expect(mentionQuote({ ...doc, content: [...doc.content, ...doc.content] },
      { ...range, startOffset: 3, endBlock: 1 })).toBeUndefined()
    expect(mentionQuote({ type: 'doc', content: [] }, range)).toBeUndefined()
  })

  it('uses UTF-16 offsets without splitting astral characters', () => {
    const doc = prose('a🚀b')
    expect(mentionQuote(doc, { ...range, startOffset: 1, endOffset: 3 })).toBe('🚀')
    expect(mentionQuote(doc, { ...range, endOffset: 2 })).toBeUndefined()
    expect(mentionQuote(doc, { ...range, startOffset: 2, endOffset: 4 })).toBeUndefined()
    for (const text of ['\uD800', '\uDC00', '\0', ' \n\t']) {
      expect(mentionQuote(prose(text), { ...range, endOffset: text.length })).toBeUndefined()
    }
  })

  it('includes separators and both code units of astral characters in the limit', () => {
    expect(MENTION_LIMIT).toBe(1000)
    const astral = '🚀'.repeat(500)
    expect(mentionQuote(prose(astral), { ...range, endOffset: 1000 })).toBe(astral)
    expect(mentionQuote(prose(astral + '!'), { ...range, endOffset: 1001 })).toBeUndefined()
    const prefix = 'a'.repeat(998)
    const doc: ProseDocument = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: prefix }, { type: 'hardBreak' }] },
      ...prose('!').content,
    ] }
    expect(mentionQuote(doc, { ...range, endBlock: 1, endOffset: 0 })).toBe(prefix + '\n\n')
    expect(mentionQuote(doc, { ...range, endBlock: 1 })).toBeUndefined()
  })
})

import { describe, expect, it } from 'vitest'
import { measureBytes, type ProseDocument } from '../shared/document'
import { buildStoryContext, resolveCitation, type SourceChapter, type StoryContext } from '../worker/ai/context'

type Block = ProseDocument['content'][number]
const paragraph = (text: string): Block => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const chapter = (id: string, ...content: Block[]): SourceChapter => ({ id, version: 3, content: { type: 'doc', content } })
const modelBytes = ({ passages }: StoryContext) =>
  measureBytes(JSON.stringify(passages.map(({ alias, text }) => ({ id: alias, text }))))

describe('buildStoryContext', () => {
  it('flattens bilingual passages with headings, marks and hard breaks in story order', () => {
    const opening = chapter('opening', {
      type: 'heading', attrs: { level: 2 }, content: [
        { type: 'text', text: 'Kota ' },
        { type: 'text', text: 'Tenggelam', marks: [{ type: 'italic' }] },
      ],
    })
    const previous = chapter('previous', paragraph('Mara hid the brass token.'))
    const prose = 'Ia menunggu.\nThe ferry arrived.'
    const active = chapter('active', {
      type: 'paragraph', content: [
        { type: 'text', text: 'Ia menunggu.', marks: [{ type: 'bold' }, { type: 'underline' }] },
        { type: 'hardBreak', marks: [{ type: 'italic' }] },
        { type: 'text', text: 'The ferry arrived. Future sentence.' },
      ],
    }, paragraph('Future paragraph.'))
    const context = buildStoryContext({ active, previous, opening, omittedEarlier: false, cursor: { block: 0, offset: prose.length } })
    expect(context.partialContext).toBe(false)
    expect(context.passages.map(({ alias, chapterId, text }) => ({ alias, chapterId, text }))).toEqual([
      { alias: 'p1', chapterId: 'opening', text: 'Kota Tenggelam' },
      { alias: 'p2', chapterId: 'previous', text: 'Mara hid the brass token.' },
      { alias: 'p3', chapterId: 'active', text: prose },
    ])
    expect(context.passages[2]).toEqual({
      id: `active:3:0:0:${prose.length}`, alias: 'p3', chapterId: 'active', chapterVersion: 3,
      block: 0, start: 0, end: prose.length, text: prose,
    })
    expect(resolveCitation(context, 'p3')).toEqual({
      chapterId: 'active', chapterVersion: 3, block: 0, start: 0, end: prose.length, quote: prose,
    })
  })

  it('keeps repeated prose locatable and canonical IDs stable when aliases change', () => {
    const text = 'Pulang.'
    const active = chapter('same', paragraph(text), paragraph(text))
    const cursor = { block: 1, offset: text.length }
    const input = { active, omittedEarlier: false, cursor }
    const first = buildStoryContext(input)
    const second = buildStoryContext({ ...input, opening: chapter('older', paragraph(text)) })

    expect(first.passages.map(({ id }) => id)).toEqual(['same:3:0:0:7', 'same:3:1:0:7'])
    expect(second.passages.map(({ id }) => id)).toEqual(['older:3:0:0:7', ...first.passages.map(({ id }) => id)])
    expect(resolveCitation(first, 'p2')).toEqual(resolveCitation(second, 'p3'))
    expect(resolveCitation(second, 'p2')).toEqual({
      chapterId: 'same', chapterVersion: 3, block: 0, start: 0, end: text.length, quote: text,
    })
  })

  it('deduplicates by chapter ID in active, previous, opening priority without future leakage', () => {
    const active = chapter('one', paragraph('Before | after cursor'), paragraph('Later block'))
    const previous = chapter('previous', paragraph('Immediate past'))
    const open = chapter('one', paragraph('Different snapshot that must not be read'))
    const input = { active, previous, omittedEarlier: false, cursor: { block: 0, offset: 7 } }
    const context = buildStoryContext({ ...input, opening: { ...open, version: 1 } })
    expect(context.passages.map(passage => passage.text)).toEqual(['Immediate past', 'Before '])
    expect(context.partialContext).toBe(false)

    const duplicated = buildStoryContext({ ...input, previous: active, opening: active })
    expect(duplicated.passages.map(passage => passage.text)).toEqual(['Before '])
    expect(duplicated.partialContext).toBe(false)

    const previousIsOpening = buildStoryContext({
      ...input, opening: chapter(previous.id, paragraph('Must choose the previous snapshot')),
    })
    expect(previousIsOpening.passages).toEqual(context.passages)
  })

  it('preserves exact UTF-16 offsets across marked runs and rejects cursors that split a surrogate pair', () => {
    const active = chapter('active', {
      type: 'paragraph', content: [
        { type: 'text', text: 'a\uD83E', marks: [{ type: 'bold' }] },
        { type: 'text', text: '\uDEB6b' },
      ],
    })
    const input = { active, omittedEarlier: false }
    expect(() => buildStoryContext({ ...input, cursor: { block: 0, offset: 2 } })).toThrow(RangeError)
    const context = buildStoryContext({ ...input, cursor: { block: 0, offset: 3 } })
    expect(resolveCitation(context, 'p1')).toEqual({
      chapterId: 'active', chapterVersion: 3, block: 0, start: 0, end: 3, quote: 'a🪶',
    })
  })

  it.each([
    { block: -1, offset: 0 },
    { block: 1, offset: 0 },
    { block: 0.5, offset: 0 },
    { block: 0, offset: -1 },
    { block: 0, offset: 4 },
    { block: 0, offset: 0.5 },
    { block: 0, offset: Infinity },
    { block: NaN, offset: 0 },
  ])('rejects invalid cursor %o', (cursor) => {
    const active = chapter('active', paragraph('abc'))
    expect(() => buildStoryContext({ active, omittedEarlier: false, cursor })).toThrow(RangeError)
  })

  it('allows only (0,0) for empty documents and omits non-meaningful prose', () => {
    const empty = { active: chapter('empty'), omittedEarlier: false }
    expect(buildStoryContext({ ...empty, cursor: { block: 0, offset: 0 } })).toEqual({ passages: [], partialContext: false })
    expect(() => buildStoryContext({ ...empty, cursor: { block: 1, offset: 0 } })).toThrow(RangeError)
    expect(() => buildStoryContext({ ...empty, cursor: { block: 0, offset: 1 } })).toThrow(RangeError)

    const active = chapter('blank', { type: 'paragraph' }, paragraph(' \t\n '), paragraph('Future prose'))
    const input = { active, cursor: { block: 2, offset: 0 } }
    expect(buildStoryContext({ ...input, omittedEarlier: false })).toEqual({ passages: [], partialContext: false })
    expect(buildStoryContext({ ...input, omittedEarlier: true })).toEqual({ passages: [], partialContext: true })
  })

  it('keeps the exact per-source UTF-16 budgets and reports only real omissions', () => {
    const activeText = 'a'.repeat(8_400)
    const previousText = 'p'.repeat(4_800)
    const openingText = 'o'.repeat(3_600)
    const prior = 'excluded ' + activeText
    const context = buildStoryContext({
      active: chapter('active', paragraph('Older active block'), paragraph(`${prior}EXCLUDED FUTURE`)),
      previous: chapter('previous', paragraph('excluded ' + previousText)),
      opening: chapter('opening', paragraph(openingText + ' excluded')),
      omittedEarlier: false, cursor: { block: 1, offset: prior.length },
    })
    const gather = (chapterId: string) => context.passages.filter(p => p.chapterId === chapterId).map(p => p.text).join('')
    expect(gather('active')).toBe(activeText)
    expect(gather('previous')).toBe(previousText)
    expect(gather('opening')).toBe(openingText)
    expect(context.partialContext).toBe(true)
    expect(context.passages.every(passage => passage.text.length === 400)).toBe(true)

    const exact = buildStoryContext({
      active: chapter('active', { type: 'paragraph' }, paragraph(activeText + 'EXCLUDED FUTURE')),
      previous: chapter('previous', paragraph(previousText)),
      opening: chapter('opening', paragraph(openingText)),
      omittedEarlier: false, cursor: { block: 1, offset: activeText.length },
    })
    expect(exact.partialContext).toBe(false)
    expect(exact.passages.map(p => p.text)).toEqual(context.passages.map(p => p.text))
  })

  it('keeps the opening head whole at surrogate boundaries in both fragments and the source budget', () => {
    const head = 'a'.repeat(399) + '🪶' + 'b'.repeat(3_198)
    const opening = chapter('opening', paragraph(head + '🪶 beyond the window'))
    const active = chapter('active')
    const context = buildStoryContext({ active, opening, omittedEarlier: false, cursor: { block: 0, offset: 0 } })
    expect(context.passages[0].end).toBe(399)
    expect(context.passages[1].start).toBe(399)
    expect(context.passages[1].text.startsWith('🪶')).toBe(true)
    expect(context.passages.map(p => p.text).join('')).toBe(head)
    expect(context.partialContext).toBe(true)
  })

  it('accounts exactly for escapes and trims from the edge farthest from the cursor', () => {
    const activeText = '"\\'.repeat(4_200)
    const previousText = 'p'.repeat(4_799) + '!'
    const context = buildStoryContext({
      active: chapter('active', paragraph(activeText)),
      previous: chapter('previous', paragraph(previousText)),
      opening: chapter('opening', paragraph('Lower priority')),
      omittedEarlier: false, cursor: { block: 0, offset: activeText.length },
    })
    expect(modelBytes(context)).toBe(19_200)
    expect(context.partialContext).toBe(true)
    expect(context.passages.some(p => p.chapterId === 'opening')).toBe(false)
    const previous = context.passages.filter(p => p.chapterId === 'previous')
    expect(previous[0].start).toBeGreaterThan(0)
    expect(previous.map(p => p.text).join('')).toBe(previousText.slice(previous[0].start))
    expect(context.passages.filter(p => p.chapterId === 'active').map(p => p.text).join('')).toBe(activeText)
  })

  it('bounds alias and JSON overhead for many tiny blocks and keeps the most recent ones', () => {
    const length = 1_100
    const active = chapter('active', ...Array.from({ length }, () => paragraph('a')))
    const context = buildStoryContext({ active, omittedEarlier: false, cursor: { block: length - 1, offset: 1 } })

    const n = context.passages.length
    expect(modelBytes(context)).toBeLessThanOrEqual(19_200)
    expect(modelBytes({
      ...context, passages: [...context.passages, { ...context.passages[0], alias: `p${n + 1}` }],
    })).toBeGreaterThan(19_200)
    expect(context.partialContext).toBe(true)
    expect(context.passages.map(p => p.block)).toEqual(Array.from({ length: n }, (_, index) => length - n + index))
    expect(context.passages.map(p => p.alias)).toEqual(Array.from({ length: n }, (_, index) => `p${index + 1}`))
  })

  it('clips a near-ceiling Unicode chapter to valid contiguous spans before the cursor', () => {
    const text = '界🪶'.repeat(71_000) + '界'
    const active = chapter('active', paragraph(text + 'FUTURE'))
    const context = buildStoryContext({
      active, opening: active, omittedEarlier: false, cursor: { block: 0, offset: text.length },
    })

    expect(context.partialContext).toBe(true)
    expect(modelBytes(context)).toBeLessThanOrEqual(19_200)
    expect(modelBytes(context)).toBeGreaterThan(19_194)
    expect(context.passages.length).toBeGreaterThan(1)
    let edge = context.passages[0].start
    expect(edge).toBeGreaterThan(text.length - 8_400)
    for (const passage of context.passages) {
      expect(passage.start).toBe(edge)
      expect(passage.text.length).toBeLessThanOrEqual(400)
      expect(passage.text).not.toMatch(/[\uD800-\uDFFF]/u)
      expect(resolveCitation(context, passage.alias)?.quote).toBe(text.slice(passage.start, passage.end))
      edge = passage.end
    }
    expect(edge).toBe(text.length)
  })
})

describe('resolveCitation', () => {
  it('accepts only an exact alias included in the current context', () => {
    const active = chapter('active', paragraph('Kunci'))
    const context = buildStoryContext({ active, omittedEarlier: false, cursor: { block: 0, offset: 5 } })
    expect(resolveCitation(context, 'p1')?.quote).toBe('Kunci')
    for (const alias of [
      'p2', 'p0', 'p01', 'P1', 'p1\n', ' p1', 'active:3:0:0:5', '__proto__', 'constructor',
      '', null, undefined, 1, ['p1'], { toString: () => { throw new Error('do not coerce aliases') } },
    ]) expect(resolveCitation(context, alias)).toBeNull()
    expect(resolveCitation({ passages: [], partialContext: true }, 'p1')).toBeNull()
  })
})

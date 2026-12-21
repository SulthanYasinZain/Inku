import { getSchema } from '@tiptap/core'
import { closeHistory, history, undo } from '@tiptap/pm/history'
import { AllSelection, EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import { expect, it } from 'vitest'
import type { ContinueResult } from '../shared/contracts'
import { CHAPTER_MAX_BYTES, measureBytes, type ProseDocument } from '../shared/document'
import { buildInsertion, captureAnchor, citationPreview } from '../src/editor/continuationText'
import { proseExtensions } from '../src/editor/prose'

const schema = getSchema(proseExtensions)
const { paragraph, heading, hardBreak } = schema.nodes
const bold = schema.marks.bold.create()
const italic = schema.marks.italic.create()
const text = schema.text.bind(schema)

function start(content: Parameters<typeof schema.topNodeType.create>[1], pos: number) {
  const doc = schema.topNodeType.create(null, content)
  return EditorState.create({ doc, selection: TextSelection.create(doc, pos), plugins: [history()] })
}

function capture(state: EditorState) {
  const anchor = captureAnchor(state)
  if (!anchor) throw new Error('Expected a valid anchor')
  return anchor
}

function insertion(state: EditorState, prose: string, anchor = capture(state)): Transaction {
  const tr = buildInsertion(state, anchor, prose)
  if (typeof tr === 'string') throw new Error(`Unexpected insertion result: ${tr}`)
  return tr
}

function flatten(state: { doc: EditorState['doc'] }) {
  return state.doc.textBetween(0, state.doc.content.size, '\n\n', '\n')
}

it('captures a top-level heading cursor in UTF-16 across marks and a hard break', () => {
  const first = paragraph.create(null, text('Previous'))
  const second = heading.create({ level: 2 }, [
    text('a😀', [bold]), hardBreak.create(null, null, [bold]), text('é', [italic]),
  ])
  const caret = first.nodeSize + 1 + 4
  let state = start([first, second], caret)
  expect(captureAnchor(state)).toEqual({ pos: caret, cursor: { block: 1, offset: 4 } })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret - 2)))
  expect(captureAnchor(state)).toBeNull()
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret, caret + 1)))
  expect(captureAnchor(state)).toBeNull()
  state = state.apply(state.tr.setSelection(new AllSelection(state.doc)))
  expect(captureAnchor(state)).toBeNull()
  expect(captureAnchor(start(paragraph.create(), 1))).toEqual({ pos: 1, cursor: { block: 0, offset: 0 } })
})

it('inserts at the captured position, not the live selection, and preserves original marks', () => {
  let state = start(paragraph.create(null, [
    text('Mara😀', [bold]), hardBreak.create(), text('left quietly', [italic]),
  ]), 12)
  const anchor = capture(state)
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 7)).setStoredMarks([bold]))
  const tr = insertion(state, 'with a 🧭', anchor)
  expect(tr.steps).toHaveLength(1)
  expect(tr.steps[0].toJSON()).toMatchObject({ from: 12, to: 12 })
  expect(flatten(state)).toBe('Mara😀\nleft quietly')
  expect(tr.doc.firstChild?.content.toJSON()).toEqual([
    { type: 'text', text: 'Mara😀', marks: [{ type: 'bold' }] },
    { type: 'hardBreak' },
    { type: 'text', text: 'left', marks: [{ type: 'italic' }] },
    { type: 'text', text: ' with a 🧭' },
    { type: 'text', text: ' quietly', marks: [{ type: 'italic' }] },
  ])
  expect(tr.selection.empty).toBe(true)
  expect(tr.selection.from).toBe(12 + ' with a 🧭'.length)
})

it('adds word-boundary spaces without trimming explicit whitespace or padding before punctuation', () => {
  const state = start(paragraph.create(null, text('Mara.left.')), 6)
  expect(flatten(insertion(state, 'She waited.'))).toBe('Mara. She waited. left.')
  expect(flatten(insertion(state, '  She waited.\t'))).toBe('Mara.  She waited.\tleft.')
  expect(flatten(insertion(start(paragraph.create(null, text('Mara.')), 5), ', alone'))).toBe('Mara, alone.')
  expect(flatten(insertion(start(paragraph.create(null, text('étaitée')), 6), 'surpris'))).toBe('était surpris ée')
})

it('keeps HTML and Markdown literal and preserves newline and blank-line structure', () => {
  const state = start(paragraph.create(null, text('Awal akhir')), 5)
  const tr = insertion(state, '<b>🌊</b>\r\n  **literal**\r\n\r\nMara\n\n\n\nEnd')
  expect(flatten(tr)).toBe('Awal<b>🌊</b>\n  **literal**\n\nMara\n\n\n\nEnd akhir')
  expect(tr.doc.childCount).toBe(4)
  expect(tr.doc.child(0).child(1).type).toBe(hardBreak)
  expect(tr.doc.child(0).child(2).marks).toEqual([])
  expect(tr.doc.child(2).content.size).toBe(0)
  expect(tr.selection.$from.index(0)).toBe(3)
  expect(tr.selection.$from.parentOffset).toBe(3)
})

it('keeps a marked heading suffix in a heading, but adds paragraphs after a heading end', () => {
  const block = heading.create({ level: 2 }, text('AB', [bold]))
  const midway = insertion(start(block, 2), 'One\n\nTwo\n\nThree')
  expect(midway.doc.content.toJSON()).toEqual([
    { type: 'heading', attrs: { level: 2 }, content: [
      { type: 'text', text: 'A', marks: [{ type: 'bold' }] }, { type: 'text', text: ' One' },
    ] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Two' }] },
    { type: 'heading', attrs: { level: 2 }, content: [
      { type: 'text', text: 'Three ' }, { type: 'text', text: 'B', marks: [{ type: 'bold' }] },
    ] },
  ])
  expect(insertion(start(block, 3), '\n\nParagraph').doc.lastChild?.type).toBe(paragraph)
})

it('rejects blank input, malformed Unicode, invalid or mismatched anchors, and invalid output JSON', () => {
  const state = start(paragraph.create(null, text('😀hello')), 1)
  const anchor = capture(state)
  expect(buildInsertion(state, anchor, ' \n\t')).toBe('invalid')
  expect(buildInsertion(state, anchor, 'bad \ud800')).toBe('invalid')
  expect(buildInsertion(state, { pos: 2, cursor: { block: 0, offset: 1 } }, 'X')).toBe('invalid')
  expect(buildInsertion(state, { ...anchor, cursor: { block: 1, offset: 0 } }, 'X')).toBe('invalid')
  expect(buildInsertion(state, { ...anchor, cursor: { block: 0, offset: 2 } }, 'X')).toBe('invalid')
  for (const pos of [0, -1, 1.5, NaN, Infinity, state.doc.content.size, state.doc.content.size + 1]) {
    expect(buildInsertion(state, { ...anchor, pos }, 'X')).toBe('invalid')
  }

  const invalid = start([paragraph.create(), heading.create({ level: 9 }, text('Unsupported'))], 1)
  expect(buildInsertion(invalid, capture(invalid), 'X')).toBe('invalid')
  expect(flatten(state)).toBe('😀hello')
})

it('enforces the exact serialized UTF-8 ceiling including JSON escaping', () => {
  const empty = start(paragraph.create(), 1)
  const atLimit = insertion(empty, '🌊'.repeat(100))
  const extra = CHAPTER_MAX_BYTES - measureBytes(JSON.stringify(atLimit.doc.toJSON()))
  const exact = insertion(empty, '🌊'.repeat(100) + 'a'.repeat(extra))
  expect(measureBytes(JSON.stringify(exact.doc.toJSON()))).toBe(CHAPTER_MAX_BYTES)
  const full = empty.apply(exact)
  expect(buildInsertion(full, capture(full), '"')).toBe('too-large')
  expect(buildInsertion(empty, capture(empty), '🌊'.repeat(Math.floor(CHAPTER_MAX_BYTES / 4)))).toBe('too-large')
  expect(buildInsertion(empty, capture(empty), 'x'.repeat(CHAPTER_MAX_BYTES + 1))).toBe('too-large')
})

it('undoes multiline insertion as one event between nearby typing events', () => {
  let state = start(paragraph.create(null, text('Original')), 9)
  state = state.apply(state.tr.insertText('!').setTime(100))
  state = state.apply(insertion(state, 'One\n\nTwo').setTime(110))
  state = state.apply(closeHistory(state.tr).setTime(120))
  state = state.apply(state.tr.insertText('!').setTime(130))

  expect(flatten(state)).toBe('Original! One\n\nTwo!')
  for (const expected of ['Original! One\n\nTwo', 'Original!', 'Original']) {
    expect(undo(state, tr => { state = state.apply(tr) })).toBe(true)
    expect(flatten(state)).toBe(expected)
  }
})

const cite: NonNullable<ContinueResult['citation']> = {
  chapterId: 'chapter', chapterVersion: 3, block: 0, start: 0, end: 0, quote: '',
}

it('uses the exact cited occurrence even across marked text and hard breaks', () => {
  const doc: ProseDocument = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Kunci😀\nbesi' }] },
    { type: 'heading', attrs: { level: 1 }, content: [
      { type: 'text', text: 'Kunci😀\nbesi / ' },
      { type: 'text', text: 'Kunci😀', marks: [{ type: 'italic' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'besi / end' },
    ] },
  ] }
  const before = 'Kunci😀\nbesi / '
  const quote = 'Kunci😀\nbesi'
  const citation = { ...cite, block: 1, start: before.length, end: before.length + quote.length, quote }
  expect(citationPreview(doc, citation)).toEqual({ before, quote, after: ' / end' })
  expect(citationPreview(doc, { ...citation, quote: 'Kunci😀 besi' })).toBeNull()
  expect(citationPreview(doc, { ...citation, start: citation.start - 1, end: citation.end - 1 })).toBeNull()
  expect(citationPreview(doc, { ...citation, block: 0 })).toBeNull()
})

it('clips both citation context edges without splitting surrogate pairs', () => {
  const before = 'a'.repeat(159)
  const after = 'b'.repeat(159)
  const prefix = `earlier😀${before}`
  const doc: ProseDocument = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: `${prefix}🌊${after}😀later` }] },
  ] }
  const citation = { ...cite, start: prefix.length, end: prefix.length + 2, quote: '🌊' }
  expect(citationPreview(doc, citation)).toEqual({ before, quote: '🌊', after })
  expect(citationPreview(doc, { ...citation, start: citation.start + 1, quote: '🌊'.slice(1) })).toBeNull()
  expect(citationPreview(doc, { ...citation, end: citation.end - 1, quote: '🌊'.slice(0, 1) })).toBeNull()
  for (const bounds of [{ block: 2 }, { start: -1 }, { start: 0.5 }, { end: 999 }, { end: citation.start, quote: '' }]) {
    expect(citationPreview(doc, { ...citation, ...bounds })).toBeNull()
  }
})

import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice, type Node } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import type { ContinueRequest, ContinueResult } from '../../shared/contracts'
import { CHAPTER_MAX_BYTES, measureBytes, validateDocument, type ProseDocument } from '../../shared/document'
import { headingLevels } from './prose'

export type ContinuationAnchor = { pos: number; cursor: ContinueRequest['cursor'] }

function splitsSurrogate(text: string, offset: number) {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

function resolveAnchor(doc: Node, pos: number) {
  if (!Number.isInteger(pos) || pos < 0 || pos > doc.content.size) return null
  const $pos = doc.resolve(pos)
  const { parent, parentOffset: offset } = $pos
  if ($pos.depth !== 1 || !parent.isTextblock) return null
  if (parent.type.name !== 'paragraph' &&
    !(parent.type.name === 'heading' && headingLevels.some(level => level === parent.attrs.level))) return null

  let supported = true
  parent.forEach(inline => {
    if (!inline.isText && !(inline.type.name === 'hardBreak' && inline.isLeaf)) supported = false
  })
  if (!supported) return null
  const text = parent.textBetween(0, parent.content.size, '', '\n')
  if (splitsSurrogate(text, offset)) return null
  return { parent, text, cursor: { block: $pos.index(0), offset } }
}

export function captureAnchor(state: EditorState): ContinuationAnchor | null {
  const { selection } = state
  if (!(selection instanceof TextSelection) || !selection.$cursor) return null
  const pos = selection.$cursor.pos
  const anchor = resolveAnchor(state.doc, pos)
  return anchor && { pos, cursor: anchor.cursor }
}

// Add a space only before a word when it would touch another word or common
// clause/sentence punctuation. Never trim or change explicit edge whitespace.
function needsSpace(left: string, right: string) {
  return /[\p{L}\p{N}\p{M}.!?,;:…]$/u.test(left) && /^[\p{L}\p{N}]/u.test(right)
}

/** Caller checks chapter, version and edit sequence. Dispatch the returned transaction,
 * then a separate closeHistory(state.tr) to isolate it from subsequent typing. */
export function buildInsertion(state: EditorState, anchor: ContinuationAnchor, prose: string): Transaction | 'invalid' | 'too-large' {
  const at = resolveAnchor(state.doc, anchor.pos)
  if (!at || at.cursor.block !== anchor.cursor.block || at.cursor.offset !== anchor.cursor.offset ||
    !prose.trim() || /[\uD800-\uDFFF]/u.test(prose)) return 'invalid'

  const { parent, text, cursor: { offset } } = at
  const left = text.slice(0, offset)
  const right = text.slice(offset)
  prose = prose.replace(/\r\n?/g, '\n')
  if (needsSpace(left, prose)) prose = ' ' + prose
  if (needsSpace(prose, right)) prose += ' '
  if (prose.length > CHAPTER_MAX_BYTES) return 'too-large'

  const { schema } = state
  const { hardBreak, paragraph } = schema.nodes
  if (!hardBreak || !paragraph) return 'invalid'
  // Match manuscript export: each pair of newlines is a paragraph boundary;
  // an unpaired newline is a hard break. Even empty lines are kept.
  const blocks = prose.split('\n\n').map((part, index, parts) => {
    const inline: Node[] = []
    for (const [lineIndex, line] of part.split('\n').entries()) {
      if (lineIndex) inline.push(hardBreak.create())
      if (line) inline.push(schema.text(line))
    }
    const content = Fragment.fromArray(inline)
    // Preserve the original block type on both sides if it still contains
    // manuscript text; a new block after the end of a heading is a paragraph.
    return index === 0 || (index === parts.length - 1 && right) ? parent.copy(content) : paragraph.create(null, content)
  })
  const slice = blocks.length === 1
    ? new Slice(blocks[0].content, 0, 0)
    : new Slice(Fragment.fromArray(blocks), 1, 1)

  // An exact zero-width step can't consume the live selection or fit by
  // expanding the replacement range around the captured point.
  const tr = state.tr
  if (tr.maybeStep(new ReplaceStep(anchor.pos, anchor.pos, slice)).failed) return 'invalid'
  const json: unknown = tr.doc.toJSON()
  if (measureBytes(JSON.stringify(json)) > CHAPTER_MAX_BYTES) return 'too-large'
  if (!validateDocument(json)) return 'invalid'
  return closeHistory(tr.setSelection(TextSelection.create(tr.doc, anchor.pos + slice.size)))
}

export function citationPreview(doc: ProseDocument, citation: NonNullable<ContinueResult['citation']>): { before: string; quote: string; after: string } | null {
  const { block, start, end, quote } = citation
  if (!Number.isInteger(block) || block < 0 || block >= doc.content.length ||
    !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null
  const text = doc.content[block].content?.map(inline => inline.type === 'hardBreak' ? '\n' : inline.text).join('') ?? ''
  if (end > text.length || splitsSurrogate(text, start) || splitsSurrogate(text, end) ||
    text.slice(start, end) !== quote) return null

  const before = Math.max(0, start - 160)
  const after = Math.min(text.length, end + 160)
  return {
    before: text.slice(before + Number(splitsSurrogate(text, before)), start),
    quote,
    after: text.slice(end, after - Number(splitsSurrogate(text, after))),
  }
}

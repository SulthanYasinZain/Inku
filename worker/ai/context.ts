import { measureBytes, type ProseDocument } from '../../shared/document'

export type SourceChapter = { id: string; version: number; content: ProseDocument }
export type ContextInput = {
  active: SourceChapter
  previous?: SourceChapter
  opening?: SourceChapter
  omittedEarlier: boolean
  cursor: { block: number; offset: number }
}
export type ContextPassage = {
  id: string
  alias: string
  chapterId: string
  chapterVersion: number
  block: number
  start: number
  end: number
  text: string
}
export type StoryContext = { passages: ContextPassage[]; partialContext: boolean }

const FRAGMENT_LIMIT = 400
const ACTIVE_LIMIT = 8_400
const PREVIOUS_LIMIT = 4_800
const OPENING_LIMIT = 3_600
const PAYLOAD_LIMIT = 19_200

type Span = Pick<ContextPassage, 'block' | 'start' | 'end' | 'text'>
type Anchor = ContextInput['cursor'] & { text: string }

function flatten(block: ProseDocument['content'][number] | undefined) {
  return block?.content?.map(inline => inline.type === 'text' ? inline.text : '\n').join('') ?? ''
}

function splitsSurrogate(text: string, offset: number) {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

function selectEdge(text: string, start: number, end: number, length: number, tail: boolean) {
  if (end - start <= length) return { start, end }
  if (tail) {
    start = end - length
    if (splitsSurrogate(text, start)) start++
  } else {
    end = start + length
    if (splitsSurrogate(text, end)) end--
  }
  return { start, end }
}

function* fragments(chapter: SourceChapter, tail: boolean, anchor?: Anchor): Generator<Span> {
  const blocks = chapter.content.content
  const last = anchor?.block ?? blocks.length - 1
  for (let block = tail ? last : 0; block >= 0 && block <= last; block += tail ? -1 : 1) {
    const cursor = anchor?.block === block ? anchor : undefined
    const text = cursor?.text ?? flatten(blocks[block])
    let end = cursor?.offset ?? text.length
    let start = 0
    while (start < end) {
      const range = selectEdge(text, start, end, FRAGMENT_LIMIT, tail)
      const fragment = text.slice(range.start, range.end)
      if (fragment.trim()) yield { block, ...range, text: fragment }
      if (tail) end = range.start
      else start = range.end
    }
  }
}

function clip(span: Span, length: number, tail: boolean): Span {
  const { start, end } = selectEdge(span.text, 0, span.text.length, length, tail)
  return { block: span.block, start: span.start + start, end: span.start + end, text: span.text.slice(start, end) }
}

export function buildStoryContext(input: ContextInput): StoryContext {
  const { active, previous, opening } = input
  const blocks = active.content.content
  const block = input.cursor?.block
  const offset = input.cursor?.offset
  if (typeof block !== 'number' || !Number.isInteger(block) || block < 0 || block >= Math.max(1, blocks.length)
    || typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) throw new RangeError('Invalid cursor')
  const text = flatten(blocks[block])
  if (offset > text.length || splitsSurrogate(text, offset)) throw new RangeError('Invalid cursor')

  const seen = new Set<string>()
  let partialContext = input.omittedEarlier
  let count = 0
  let bytesLeft = PAYLOAD_LIMIT - 2 // JSON array brackets

  function take(chapter: SourceChapter | undefined, charsLeft: number, tail: boolean, anchor?: Anchor) {
    const passages: Omit<ContextPassage, 'alias'>[] = []
    if (!chapter || seen.has(chapter.id)) return passages
    seen.add(chapter.id)
    for (const span of fragments(chapter, tail, anchor)) {
      // Aliases get assigned in story order below. Their total JSON cost is independent of selection order.
      const alias = `p${count + 1}`
      const cost = (value: string) => measureBytes(JSON.stringify({ id: alias, text: value })) + (count ? 1 : 0)
      let selected = clip(span, charsLeft, tail)
      let bytes = cost(selected.text)
      if (bytes > bytesLeft) {
        // Find the longest edge fragment that fits, counting escaping and UTF-8 exactly.
        let lo = 0
        let hi = selected.text.length
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if (cost(clip(selected, mid, tail).text) <= bytesLeft) lo = mid
          else hi = mid - 1
        }
        selected = clip(selected, lo, tail)
        bytes = cost(selected.text)
      }
      if (selected.text.trim()) {
        const { id: chapterId, version: chapterVersion } = chapter
        passages.push({
          id: `${chapterId}:${chapterVersion}:${selected.block}:${selected.start}:${selected.end}`,
          chapterId, chapterVersion, ...selected,
        })
        count++
        charsLeft -= selected.text.length
        bytesLeft -= bytes
      }
      const excluded = tail ? span.text.slice(0, selected.start - span.start) : span.text.slice(selected.end - span.start)
      if (excluded.trim()) {
        partialContext = true
        break
      }
    }
    return tail ? passages.reverse() : passages
  }

  const activePassages = take(active, ACTIVE_LIMIT, true, { block, offset, text })
  const previousPassages = take(previous, PREVIOUS_LIMIT, true)
  const openingPassages = take(opening, OPENING_LIMIT, false)
  const passages = [...openingPassages, ...previousPassages, ...activePassages]
    .map((passage, index) => ({ ...passage, alias: `p${index + 1}` }))
  return { passages, partialContext }
}

export function resolveCitation(context: StoryContext, alias: unknown) {
  if (typeof alias !== 'string') return null
  const passage = context.passages.find(passage => passage.alias === alias)
  if (!passage) return null
  const { chapterId, chapterVersion, block, start, end, text: quote } = passage
  return { chapterId, chapterVersion, block, start, end, quote }
}

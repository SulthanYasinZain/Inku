import type { ProseDocument } from './document'

export const MENTION_LIMIT = 1000

export type MentionRange = {
  startBlock: number
  startOffset: number
  endBlock: number
  endOffset: number
}

export type MentionInput = MentionRange & {
  volumeId: string
  chapterId: string
  chapterVersion: number
}

export type DeckMention = MentionInput & {
  id: string
  entryId: string
  quote: string
  volumeTitle: string
  chapterTitle: string
  stale: boolean
  createdAt: number
}

export type MentionPage = { mentions: DeckMention[]; nextCursor: string | null }

const inputKeys = ['volumeId', 'chapterId', 'chapterVersion', 'startBlock', 'startOffset', 'endBlock', 'endOffset'] as const
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && uuid.test(value)
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isRange(range: {
  startBlock: unknown; startOffset: unknown; endBlock: unknown; endOffset: unknown
}): range is MentionRange {
  const { startBlock, startOffset, endBlock, endOffset } = range
  return isIndex(startBlock) && isIndex(startOffset) && isIndex(endBlock) && isIndex(endOffset)
    && (startBlock < endBlock || (startBlock === endBlock && startOffset < endOffset))
}

export function parseMentionInput(value: unknown): MentionInput | undefined {
  if (typeof value !== 'object' || value === null) return
  try {
    if (Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
      || Reflect.ownKeys(value).length !== inputKeys.length) return
    const fields = {} as Record<(typeof inputKeys)[number], unknown>
    for (const key of inputKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return
      fields[key] = descriptor.value
    }
    const { volumeId, chapterId, chapterVersion, ...range } = fields
    if (isUuid(volumeId) && isUuid(chapterId) && isIndex(chapterVersion) && chapterVersion >= 1 && isRange(range)) {
      return { volumeId, chapterId, chapterVersion, ...range }
    }
  } catch {
    // Reflection can throw on malformed inputs such as revoked proxies.
    return undefined
  }
}

/** Extract a passage from a validated document; offsets and the limit count UTF-16 code units. */
export function mentionQuote(doc: ProseDocument, range: MentionRange): string | undefined {
  if (!isRange(range)) return
  const { startBlock, startOffset, endBlock, endOffset } = range
  if (endBlock >= doc.content.length || endBlock - startBlock >= MENTION_LIMIT) return

  let quote = ''
  for (let block = startBlock; block <= endBlock; block++) {
    const text = doc.content[block].content?.map((node) => node.type === 'text' ? node.text : '\n').join('') ?? ''
    const start = block === startBlock ? startOffset : 0
    const end = block === endBlock ? endOffset : text.length
    if (start > text.length || end > text.length) return
    if (block !== startBlock) quote += '\n'
    quote += text.slice(start, end)
    if (quote.length > MENTION_LIMIT) return
  }

  // In Unicode mode, this surrogate range matches only unpaired surrogates.
  if (quote.trim() && !/[\0\uD800-\uDFFF]/u.test(quote)) return quote
}

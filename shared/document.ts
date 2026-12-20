export const CHAPTER_WARN_BYTES = 400_000
export const CHAPTER_MAX_BYTES = 500_000
export const DOCUMENT_SCHEMA_VERSION = 1
export const DOCUMENT_NODE_LIMIT = 100_000

const markTypes = ['bold', 'italic', 'underline', 'strike'] as const
type Mark = { type: (typeof markTypes)[number] }
type Inline = ({ type: 'text'; text: string } | { type: 'hardBreak' }) & { marks?: Mark[] }
type Block = ({ type: 'paragraph' } | { type: 'heading'; attrs: { level: 1 | 2 | 3 } }) & { content?: Inline[] }
export type ProseDocument = { type: 'doc'; content: Block[] }

export const DEFAULT_DOC: ProseDocument = { type: 'doc', content: [{ type: 'paragraph' }] }

export function measureBytes(json: string) {
  return new TextEncoder().encode(json).byteLength
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function onlyKeys(value: Record<string, unknown>, ...allowed: string[]) {
  for (const key in value) {
    if (!Object.hasOwn(value, key) || !allowed.includes(key)) return false
  }
  return true
}

function validMarks(marks: unknown) {
  if (!Array.isArray(marks) || marks.length > markTypes.length) return false
  let seen = 0
  for (const mark of marks) {
    if (!record(mark) || !onlyKeys(mark, 'type')) return false
    const index = markTypes.findIndex((type) => type === mark.type)
    if (index < 0 || (seen & (1 << index))) return false
    seen |= 1 << index
  }
  return true
}

/** Match the editor schema. Fixed doc → block → inline depth rejects all deeper trees without recursion. */
export function validateDocument(value: unknown): value is ProseDocument {
  if (!record(value) || value.type !== 'doc' || !onlyKeys(value, 'type', 'content')) return false
  if (!Array.isArray(value.content)) return false
  let count = 1 + value.content.length
  if (count > DOCUMENT_NODE_LIMIT) return false

  for (const block of value.content) {
    if (!record(block)) return false
    if (block.type === 'paragraph') {
      if (!onlyKeys(block, 'type', 'content')) return false
    } else if (block.type === 'heading') {
      if (!onlyKeys(block, 'type', 'attrs', 'content') || !record(block.attrs) || !onlyKeys(block.attrs, 'level')) return false
      const { level } = block.attrs
      if (level !== 1 && level !== 2 && level !== 3) return false
    } else {
      return false
    }
    if (!('content' in block)) continue
    if (!Array.isArray(block.content)) return false
    count += block.content.length
    if (count > DOCUMENT_NODE_LIMIT) return false
    for (const inline of block.content) {
      if (!record(inline)) return false
      if (inline.type === 'text') {
        if (typeof inline.text !== 'string' || !inline.text || !onlyKeys(inline, 'type', 'text', 'marks')) return false
      } else if (inline.type !== 'hardBreak' || !onlyKeys(inline, 'type', 'marks')) {
        return false
      }
      if ('marks' in inline && !validMarks(inline.marks)) return false
    }
  }
  return true
}

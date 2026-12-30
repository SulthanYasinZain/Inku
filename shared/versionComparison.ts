import type { ProseDocument } from './document'

export type ComparisonBlock = {
  kind: 'paragraph' | 'heading'
  level: 1 | 2 | 3 | null
  text: string
}

export type VersionComparisonRow =
  | { kind: 'unchanged'; block: ComparisonBlock }
  | { kind: 'added'; block: ComparisonBlock }
  | { kind: 'removed'; block: ComparisonBlock }
  | { kind: 'changed'; before: ComparisonBlock; after: ComparisonBlock }

type RawRow =
  | { kind: 'unchanged' | 'added' | 'removed'; block: ComparisonBlock }

const DIFF_CELL_LIMIT = 1_000_000

function blockKey(block: ComparisonBlock) {
  return block.kind + '\u0000' + (block.level ?? 0) + '\u0000' + block.text
}

function flattenBlocks(content: ProseDocument) {
  return content.content.map((block): ComparisonBlock => {
    let text = ''
    for (const inline of block.content ?? []) {
      text += inline.type === 'text' ? inline.text : '\n'
    }
    return block.type === 'heading'
      ? { kind: 'heading', level: block.attrs.level, text }
      : { kind: 'paragraph', level: null, text }
  })
}

/** Flatten supported prose into the readable block sequence used by comparison and history UI. */
export function readableBlocks(content: ProseDocument): ComparisonBlock[] {
  return flattenBlocks(content)
}

function diffMiddle(before: ComparisonBlock[], after: ComparisonBlock[]): RawRow[] {
  const n = before.length
  const m = after.length
  if (n === 0) return after.map((block) => ({ kind: 'added' as const, block }))
  if (m === 0) return before.map((block) => ({ kind: 'removed' as const, block }))

  const beforeKeys = before.map(blockKey)
  const afterKeys = after.map(blockKey)
  if (n * m > DIFF_CELL_LIMIT) {
    return [
      ...before.map((block) => ({ kind: 'removed' as const, block })),
      ...after.map((block) => ({ kind: 'added' as const, block })),
    ]
  }

  const width = m + 1
  const lcs = new Int32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = beforeKeys[i] === afterKeys[j]
        ? lcs[(i + 1) * width + j + 1] + 1
        : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
    }
  }

  const rows: RawRow[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && beforeKeys[i] === afterKeys[j]) {
      rows.push({ kind: 'unchanged', block: before[i] })
      i++
      j++
    } else if (i < n && (j === m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      rows.push({ kind: 'removed', block: before[i] })
      i++
    } else {
      rows.push({ kind: 'added', block: after[j] })
      j++
    }
  }
  return rows
}

function pairChanges(raw: RawRow[]): VersionComparisonRow[] {
  const rows: VersionComparisonRow[] = []
  let index = 0
  while (index < raw.length) {
    if (raw[index].kind === 'unchanged') {
      rows.push({ kind: 'unchanged', block: raw[index].block })
      index++
      continue
    }
    const removed: ComparisonBlock[] = []
    const added: ComparisonBlock[] = []
    while (index < raw.length && raw[index].kind !== 'unchanged') {
      const row = raw[index]
      if (row.kind === 'removed') removed.push(row.block)
      else if (row.kind === 'added') added.push(row.block)
      index++
    }
    const paired = Math.min(removed.length, added.length)
    for (let i = 0; i < paired; i++) rows.push({ kind: 'changed', before: removed[i], after: added[i] })
    for (let i = paired; i < removed.length; i++) rows.push({ kind: 'removed', block: removed[i] })
    for (let i = paired; i < added.length; i++) rows.push({ kind: 'added', block: added[i] })
  }
  return rows
}

/** Deterministic block-level diff of two saved chapter documents; inputs are never mutated. */
export function compareChapterVersions(before: ProseDocument, after: ProseDocument): VersionComparisonRow[] {
  const a = readableBlocks(before)
  const b = readableBlocks(after)
  const aKeys = a.map(blockKey)
  const bKeys = b.map(blockKey)

  let start = 0
  while (start < a.length && start < b.length && aKeys[start] === bKeys[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && aKeys[endA - 1] === bKeys[endB - 1]) {
    endA--
    endB--
  }

  const raw: RawRow[] = []
  for (let i = 0; i < start; i++) raw.push({ kind: 'unchanged', block: a[i] })
  raw.push(...diffMiddle(a.slice(start, endA), b.slice(start, endB)))
  for (let i = endA; i < a.length; i++) raw.push({ kind: 'unchanged', block: a[i] })
  return pairChanges(raw)
}

import { TextSelection, type EditorState } from '@tiptap/pm/state'
import { MENTION_LIMIT, type MentionInput, type MentionRange } from '../../shared/mentions'
import { ContinuationError, requireEdition } from './continuation'
import type { ChapterSync } from './sync'

export function captureMention(state: EditorState): { range: MentionRange; quote: string } | undefined {
  const { selection, doc } = state
  if (!(selection instanceof TextSelection) || selection.empty) return
  const { $from, $to } = selection
  if ($from.depth !== 1 || $to.depth !== 1) return
  const startBlock = $from.index(0)
  const endBlock = $to.index(0)
  const startOffset = $from.parentOffset
  const endOffset = $to.parentOffset
  // Each block boundary occupies two PM positions but contributes one newline.
  if ($to.pos - $from.pos - (endBlock - startBlock) > MENTION_LIMIT) return

  const parts: string[] = []
  for (let index = startBlock; index <= endBlock; index++) {
    const block = doc.child(index)
    if (block.type.name !== 'paragraph' && block.type.name !== 'heading') return
    parts.push(block.textBetween(
      index === startBlock ? startOffset : 0,
      index === endBlock ? endOffset : block.content.size,
      null,
      (leaf) => leaf.type.name === 'hardBreak' ? '\n' : '',
    ))
  }
  const quote = parts.join('\n')
  // With the Unicode flag, the surrogate class only matches unpaired units.
  if (!quote.trim() || /[\u0000\uD800-\uDFFF]/u.test(quote) || quote.length > MENTION_LIMIT) return
  return { range: { startBlock, startOffset, endBlock, endOffset }, quote }
}

export async function prepareMention(options: {
  sync: Pick<ChapterSync, 'continuationSnapshot' | 'state' | 'flush'>
  editSeq: number
  volumeId: string
  chapterId: string
  range: MentionRange
  signal: AbortSignal
  isCurrent: () => boolean
}): Promise<MentionInput> {
  const { sync, editSeq, volumeId, chapterId, range, signal, isCurrent } = options
  const { startBlock, startOffset, endBlock, endOffset } = range
  const guard = () => {
    signal.throwIfAborted()
    if (!isCurrent()) throw new ContinuationError('stale')
  }
  guard()
  requireEdition(sync, editSeq)
  const saved = await sync.flush().catch(() => false)
  guard()
  requireEdition(sync, editSeq)
  if (!saved) throw new ContinuationError('sync')
  const chapterVersion = sync.continuationSnapshot.version
  requireEdition(sync, editSeq, chapterVersion)
  return { volumeId, chapterId, chapterVersion, startBlock, startOffset, endBlock, endOffset }
}

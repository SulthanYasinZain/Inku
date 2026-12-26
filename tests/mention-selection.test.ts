import { getSchema } from '@tiptap/core'
import { AllSelection, EditorState, TextSelection } from '@tiptap/pm/state'
import { describe, expect, it, vi } from 'vitest'
import type { ChapterDetail } from '../shared/contracts'
import { DOCUMENT_SCHEMA_VERSION, validateDocument } from '../shared/document'
import { MENTION_LIMIT, mentionQuote } from '../shared/mentions'
import { captureMention, prepareMention } from '../src/editor/mentionSelection'
import { proseExtensions } from '../src/editor/prose'
import { ChapterSync } from '../src/editor/sync'

const schema = getSchema(proseExtensions)
const { paragraph, heading, hardBreak } = schema.nodes

function select(content: Parameters<typeof schema.topNodeType.create>[1], from: number, to: number) {
  const doc = schema.topNodeType.create(null, content)
  return EditorState.create({ doc, selection: TextSelection.create(doc, from, to) })
}

describe('captureMention', () => {
  it('normalizes a reversed selection across a marked heading, a hard break and an empty paragraph', () => {
    const first = heading.create({ level: 2 }, [
      schema.text('A😀', [schema.marks.bold.create()]), hardBreak.create(),
      schema.text('B', [schema.marks.italic.create()]),
    ])
    const empty = paragraph.create()
    const last = paragraph.create(null, schema.text('Cloud'))
    const state = select([first, empty, last], first.nodeSize + empty.nodeSize + 3, 2)
    const captured = captureMention(state)
    expect(captured).toEqual({
      range: { startBlock: 0, startOffset: 1, endBlock: 2, endOffset: 2 },
      quote: '😀\nB\n\nCl',
    })
    const json: unknown = state.doc.toJSON()
    if (!captured || !validateDocument(json)) throw new Error('Expected a valid passage and document')
    expect(mentionQuote(json, captured.range)).toBe(captured.quote)
  })

  it('counts UTF-16 units and preserves whitespace in a valid quote', () => {
    const value = ' ' + '😀'.repeat((MENTION_LIMIT - 2) / 2) + ' '
    const block = paragraph.create(null, schema.text(value + '!'))
    expect(captureMention(select(block, 1, 1 + value.length))?.quote).toBe(value)
    expect(captureMention(select(block, 1, 2 + value.length))).toBeUndefined()
    expect(captureMention(select([block, paragraph.create()], 1, block.nodeSize + 1))).toBeUndefined()
  })

  it.each([
    [' \t ', 1, 4], ['A\0B', 1, 4], ['A😀B', 3, 5], ['A😀B', 1, 3],
  ] as const)('rejects invalid text in %j (%i–%i)', (value, from, to) => {
    expect(captureMention(select(paragraph.create(null, schema.text(value)), from, to))).toBeUndefined()
  })

  it('rejects collapsed and non-text selections', () => {
    const state = select(paragraph.create(null, schema.text('A')), 1, 1)
    expect(captureMention(state)).toBeUndefined()
    expect(captureMention(state.apply(state.tr.setSelection(new AllSelection(state.doc))))).toBeUndefined()
  })
})

const key = { userId: 'writer', storyId: 'story', chapterId: 'chapter' }
const chapter: ChapterDetail = {
  id: key.chapterId, storyId: key.storyId, volumeId: 'volume', title: 'Title', position: 1,
  schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 1, updatedAt: 1,
  content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mara' }] }] },
}
const range = { startBlock: 0, startOffset: 0, endBlock: 0, endOffset: 4 }

function setup() {
  const put = vi.fn(async () => ({ id: chapter.id, updatedAt: 2, version: 2 }))
  const sync = new ChapterSync(key, chapter, {
    writeDraft: async () => {}, removeDraft: async () => {}, put, get: async () => chapter,
    onChange: vi.fn(), onSaved: vi.fn(), onMeasure: vi.fn(),
  }, { online: true })
  const controller = new AbortController()
  const isCurrent = vi.fn(() => true)
  const prepare = () => prepareMention({
    sync, editSeq: sync.continuationSnapshot.editSeq, volumeId: chapter.volumeId, chapterId: chapter.id,
    range: Object.assign({}, range, { quote: 'Mara' }), signal: controller.signal, isCurrent,
  })
  return { sync, put, controller, isCurrent, prepare }
}

describe('prepareMention', () => {
  it('rejects a failed PUT and returns only acknowledged range metadata after retry', async () => {
    const { sync, put, prepare } = setup()
    try {
      sync.edit({ title: 'New title' })
      put.mockRejectedValueOnce(new Error('save failed'))
      await expect(prepare()).rejects.toMatchObject({ issue: 'sync' })
      await expect(prepare()).resolves.toEqual({
        ...range, volumeId: chapter.volumeId, chapterId: chapter.id, chapterVersion: 2,
      })
      expect(put).toHaveBeenCalledTimes(2)
    } finally { await sync.dispose() }
  })

  it.each(['offline', 'session', 'abort', 'stale'] as const)('blocks %s before flushing', async (reason) => {
    const { sync, controller, isCurrent, prepare } = setup()
    const flush = vi.spyOn(sync, 'flush')
    try {
      if (reason === 'offline') sync.setOnline(false)
      if (reason === 'session') sync.setAuthorized(false)
      if (reason === 'abort') controller.abort()
      if (reason === 'stale') isCurrent.mockReturnValue(false)
      await expect(prepare()).rejects.toMatchObject(reason === 'abort' ? { name: 'AbortError' } : { issue: reason })
      expect(flush).not.toHaveBeenCalled()
    } finally { await sync.dispose() }
  })

  it.each(['edit', 'origin', 'abort'] as const)('rejects %s during a flush', async (reason) => {
    const { sync, put, controller, isCurrent, prepare } = setup()
    try {
      sync.edit({ title: 'New title' })
      put.mockImplementationOnce(async () => {
        if (reason === 'edit') sync.edit({ title: 'Later title' })
        if (reason === 'origin') isCurrent.mockReturnValue(false)
        if (reason === 'abort') controller.abort()
        return { id: chapter.id, updatedAt: 2, version: 2 }
      }).mockResolvedValueOnce({ id: chapter.id, updatedAt: 3, version: 3 })
      await expect(prepare()).rejects.toMatchObject(reason === 'abort' ? { name: 'AbortError' } : { issue: 'stale' })
      expect(sync.state.dirty).toBe(false)
    } finally { await sync.dispose() }
  })

  it('requires acknowledgement even when flush claims success', async () => {
    const { sync, prepare } = setup()
    try {
      sync.edit({ title: 'New title' })
      vi.spyOn(sync, 'flush').mockResolvedValue(true)
      await expect(prepare()).rejects.toMatchObject({ issue: 'sync' })
    } finally { await sync.dispose() }
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { StoryDetail, StoryExportPage } from '../shared/contracts'
import { DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION } from '../shared/document'
import { chapterTextBlob, textFileName } from '../src/editor/recoveryCopy'
import { assembleStoryExport } from '../src/editor/storyExport'

const storyId = 'story-1'
const path = `/api/stories/${storyId}`
const time = { createdAt: 1, updatedAt: 1 }

function fixture() {
  const volumes = [
    { id: 'first', position: 2, title: 'Bagian awal', chapterCount: 5, ...time, chapters: [1, 2, 3, 5, 6].map(position => ({
      id: `a${position}`, position, title: `Bab ${position}`, schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 4, ...time,
    })) },
    { id: 'empty', position: 3, title: 'Jilid kosong', chapterCount: 0, ...time, chapters: [] },
    { id: 'last', position: 7, title: 'Volume akhir', chapterCount: 1, ...time, chapters: [
      { id: 'b', position: 1, title: 'Pulang 🌕', schemaVersion: DOCUMENT_SCHEMA_VERSION, version: 1, ...time },
    ] },
    { id: 'empty-last', position: 12, title: 'Jilid kosong di akhir', chapterCount: 0, ...time, chapters: [] },
  ]
  const chapters: StoryExportPage['chapters'] = volumes.flatMap(volume => volume.chapters.map(chapter => ({
    ...chapter, volumeId: volume.id, volumePosition: volume.position, storyId, content: DEFAULT_DOC,
  })))
  chapters[5].content = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Kembali' }] },
    { type: 'paragraph', content: [
      { type: 'text', text: 'Écho', marks: [{ type: 'italic' }] }, { type: 'hardBreak' }, { type: 'text', text: '東京' },
    ] },
    { type: 'paragraph' },
    { type: 'paragraph', content: [{ type: 'text', text: 'Sampai jumpa.' }] },
  ] }
  const story: StoryDetail = {
    id: storyId, title: 'Laut & 海', coverColor: 'stone', slot: 1, ...time, volumeCount: volumes.length,
    chapterCount: chapters.length, volumes,
  }
  return {
    outline: { story },
    first: { chapters: chapters.slice(0, 4), nextCursor: '2:5' } satisfies StoryExportPage,
    last: { chapters: chapters.slice(4), nextCursor: null } satisfies StoryExportPage,
  }
}

describe('assembleStoryExport', () => {
  it('uses a fresh manifest and one cursor at a time; preserves titles, order, formatting and UTF-8', async () => {
    const { outline, first, last } = fixture()
    outline.story.volumes[0].chapters.reverse()
    outline.story.volumes.reverse()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    const { signal } = new AbortController()
    const { title, blob } = await assembleStoryExport(storyId, read, signal)
    expect(read.mock.calls).toEqual([[path, signal], [`${path}/export`, signal], [`${path}/export?cursor=2:5`, signal]])
    expect(title).toBe('Laut & 海')
    expect(blob.type).toBe('text/plain;charset=utf-8')
    expect(await blob.text()).toBe(
      'Laut & 海\n\nBagian awal\n\nBab 1\n\n\n\nBab 2\n\n\n\nBab 3\n\n\n\nBab 5\n\n\n\nBab 6\n\n\n\n' +
      'Jilid kosong\n\nVolume akhir\n\nPulang 🌕\n\nKembali\n\nÉcho\n東京\n\n\n\nSampai jumpa.\n\nJilid kosong di akhir\n',
    )
  })

  it.each(['epub', 'docx'] as const)('validates every page before building %s', async (format) => {
    const { outline, first, last } = fixture()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    const result = await assembleStoryExport(storyId, read, new AbortController().signal, format)
    expect(result.title).toBe('Laut & 海')
    expect(result.format).toBe(format)
    expect(result.blob.type).toBe(format === 'epub' ? 'application/epub+zip'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(result.blob.size).toBeGreaterThan(0)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('rejects a malformed later page for structured exports before building', async () => {
    const { outline, first, last } = fixture()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockResolvedValueOnce({
      ...last, chapters: [{ ...last.chapters[0], version: 99 }, last.chapters[1]],
    })
    await expect(assembleStoryExport(storyId, read, new AbortController().signal, 'epub')).rejects.toThrow(/manifest/)
  })

  it('still verifies the export route for a story containing no chapters', async () => {
    const { outline } = fixture()
    outline.story.chapterCount = 0
    outline.story.volumes = outline.story.volumes.filter(volume => !volume.chapterCount)
    outline.story.volumeCount = outline.story.volumes.length
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce({ chapters: [], nextCursor: null })
    const result = await assembleStoryExport(storyId, read, new AbortController().signal)
    expect(read).toHaveBeenCalledTimes(2)
    expect(await result.blob.text()).toBe('Laut & 海\n\nJilid kosong\n\nJilid kosong di akhir\n')
  })

  it.each([
    ['another story', { storyId: 'story-other' }],
    ['another chapter', { id: 'unrelated' }],
    ['another volume ID', { volumeId: 'moved' }],
    ['another volume position', { volumePosition: 10 }],
    ['another chapter position', { position: 99 }],
    ['a changed saved version', { version: 7 }],
    ['a changed title', { title: 'Different title' }],
    ['an unsupported schema', { schemaVersion: DOCUMENT_SCHEMA_VERSION + 1 }],
    ['a malformed document', { content: { type: 'doc', content: [{ type: 'html' }] } }],
  ])('rejects the whole export when a later page has %s', async (_, change) => {
    const { outline, first, last } = fixture()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockResolvedValueOnce({
      ...last, chapters: [{ ...last.chapters[0], ...change }, last.chapters[1]],
    })
    await expect(assembleStoryExport(storyId, read, new AbortController().signal)).rejects.toThrow(/manifest/)
  })

  it.each(['missing', 'duplicate', 'non-advancing', 'extra', 'oversized', 'wrong shape'] as const)(
    'rejects %s pages without following a bad cursor', async (fault) => {
      const { outline, first, last } = fixture()
      const page = {
        missing: { ...last, chapters: [] },
        duplicate: { ...last, chapters: [last.chapters[0], last.chapters[0]] },
        'non-advancing': { chapters: last.chapters.slice(0, 1), nextCursor: first.nextCursor },
        extra: { ...last, chapters: [...last.chapters, last.chapters[1]] },
        oversized: { chapters: [...first.chapters, last.chapters[0]], nextCursor: '2:6' },
        'wrong shape': { nextCursor: null },
      }[fault]
      const read = vi.fn().mockResolvedValueOnce(outline)
      if (fault !== 'oversized') read.mockResolvedValueOnce(first)
      read.mockResolvedValueOnce(page)
      await expect(assembleStoryExport(storyId, read, new AbortController().signal)).rejects.toThrow(/manifest/)
      expect(read).toHaveBeenCalledTimes(fault === 'oversized' ? 2 : 3)
    },
  )

  it('rejects a malformed manifest before requesting prose', async () => {
    const { outline } = fixture()
    outline.story.volumes[0].chapters[1].id = outline.story.volumes[0].chapters[0].id
    const read = vi.fn().mockResolvedValue(outline)
    await expect(assembleStoryExport(storyId, read, new AbortController().signal)).rejects.toThrow(/manifest/)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('rejects a network failure rather than returning a partial file, and a retry starts from the outline', async () => {
    const { outline, first, last } = fixture()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    const { signal } = new AbortController()
    await expect(assembleStoryExport(storyId, read, signal)).rejects.toThrow('offline')
    const { blob } = await assembleStoryExport(storyId, read, signal)
    expect(read.mock.calls[3]).toEqual([path, signal])
    expect(await blob.text()).toContain('Jilid kosong di akhir')
  })

  it('rejects an abort even when the last read still resolves', async () => {
    const { outline, first, last } = fixture()
    const controller = new AbortController()
    const read = vi.fn().mockResolvedValueOnce(outline).mockResolvedValueOnce(first).mockImplementationOnce(() => {
      controller.abort()
      return Promise.resolve(last)
    })
    await expect(assembleStoryExport(storyId, read, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('text downloads', () => {
  it('makes a bounded, portable filename without stripping Unicode', () => {
    expect(textFileName('Pulang / 海:\u0000 ')).toBe('Pulang - 海--.txt')
    expect(textFileName('.. . ')).toBe('Inku.txt')
    expect(textFileName('Con.notes')).toBe('_Con.notes.txt')
    expect(textFileName('LPT²')).toBe('_LPT².txt')
    expect(textFileName('🌕'.repeat(200))).toBe(`${'🌕'.repeat(60)}.txt`)
    expect(textFileName(`${'a'.repeat(99)}.b`)).toBe(`${'a'.repeat(99)}.txt`)
  })

  it('keeps the complete latest chapter in the download Blob even over the cloud limit', async () => {
    const latest = '海'.repeat(180_000)
    const blob = chapterTextBlob('Kini: 🌕', { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: latest }] },
    ] })
    expect(blob.type).toBe('text/plain;charset=utf-8')
    expect(await blob.text()).toBe(`Kini: 🌕\n\n${latest}\n`)
  })
})

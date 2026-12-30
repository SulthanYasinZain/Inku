import { normalizeTitle, type StoryExportPage } from '../../shared/contracts'
import { DOCUMENT_SCHEMA_VERSION, validateDocument } from '../../shared/document'
import { storiesApi } from '../library/api'
import { buildStoryExportBlob, type StoryExportBook, type StoryExportFormat } from './exportFormats'
import { plainText, TEXT_MIME } from './recoveryCopy'

type ReadSavedStory = (path: string, signal: AbortSignal) => Promise<unknown>
type Entry = { id: string; title: string; position: number }
type Chapter = Entry & { version: number }
type Volume = Entry & { chapters: Chapter[] }

function invalid(): never {
  throw new Error('Saved story does not match the export manifest')
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid()
  return value
}

function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid()
  return value
}

function heading(value: unknown) {
  const title = normalizeTitle(value)
  if (!title || title !== value) invalid()
  return title
}

function entry(row: Record<string, unknown>, seen: Set<string>): Entry {
  const { id } = row
  if (typeof id !== 'string' || !id || seen.has(id)) invalid()
  seen.add(id)
  return { id, position: positive(row.position), title: heading(row.title) }
}

function ordered<T extends Entry>(rows: T[]) {
  rows.sort((a, b) => a.position - b.position)
  if (rows.some((row, index) => row.position === rows[index - 1]?.position)) invalid()
  return rows
}

function manifest(response: unknown, storyId: string) {
  const story = record(record(response).story)
  if (story.id !== storyId) invalid()
  const volumeIds = new Set<string>()
  const chapterIds = new Set<string>()
  const volumes = ordered(array(story.volumes).map((value): Volume => {
    const row = record(value)
    const volume = entry(row, volumeIds)
    const chapters = ordered(array(row.chapters).map((value): Chapter => {
      const chapter = record(value)
      if (chapter.schemaVersion !== DOCUMENT_SCHEMA_VERSION) invalid()
      return { ...entry(chapter, chapterIds), version: positive(chapter.version) }
    }))
    if (row.chapterCount !== chapters.length) invalid()
    return { ...volume, chapters }
  }))
  if (story.volumeCount !== volumes.length || story.chapterCount !== chapterIds.size) invalid()
  return { title: heading(story.title), volumes, count: chapterIds.size }
}

/** Use the fresh outline as the point-in-time reference; text streams pages, while packaged formats keep validated chapters. */
export async function assembleStoryExport(
  storyId: string,
  read: ReadSavedStory,
  signal: AbortSignal,
  format: StoryExportFormat = 'txt',
) {
  const path = storiesApi(storyId)
  signal.throwIfAborted()
  const reference = manifest(await read(path, signal), storyId)
  signal.throwIfAborted()
  const parts = format === 'txt' ? [`${reference.title}\n`] : []
  const bookVolumes: StoryExportBook['volumes'] = format === 'txt' ? []
    : reference.volumes.map((volume) => ({ title: volume.title, chapters: [] }))
  let volumeIndex = 0
  let chapterIndex = 0
  let remaining = reference.count
  let cursor: StoryExportPage['nextCursor'] = null

  function openVolume() {
    if (chapterIndex === 0 && format === 'txt') parts.push(`\n${reference.volumes[volumeIndex].title}\n`)
  }

  do {
    const page = record(await read(`${path}/export${cursor ? `?cursor=${cursor}` : ''}`, signal))
    signal.throwIfAborted()
    const chapters = array(page.chapters)
    if (chapters.length > 4 || chapters.length > remaining || (!chapters.length && remaining)) invalid()
    let lastPair: string | null = null
    for (const value of chapters) {
      while (reference.volumes[volumeIndex]?.chapters.length === 0) {
        openVolume()
        volumeIndex++
      }
      const volume = reference.volumes[volumeIndex]
      const expected = volume?.chapters[chapterIndex]
      const chapter = record(value)
      if (!expected || chapter.id !== expected.id || chapter.storyId !== storyId ||
          chapter.volumeId !== volume.id || chapter.volumePosition !== volume.position ||
          chapter.position !== expected.position || chapter.version !== expected.version ||
          chapter.title !== expected.title || chapter.schemaVersion !== DOCUMENT_SCHEMA_VERSION ||
          !validateDocument(chapter.content)) invalid()
      openVolume()
      if (format === 'txt') parts.push('\n', plainText(expected.title, chapter.content))
      else bookVolumes[volumeIndex].chapters.push({ title: expected.title, content: chapter.content })
      lastPair = `${volume.position}:${expected.position}`
      remaining--
      if (++chapterIndex === volume.chapters.length) {
        chapterIndex = 0
        volumeIndex++
      }
    }
    const next = remaining ? lastPair : null
    if (page.nextCursor !== next || (next !== null && next === cursor)) invalid()
    cursor = next
  } while (cursor !== null)

  while (volumeIndex < reference.volumes.length) {
    openVolume()
    volumeIndex++
  }
  signal.throwIfAborted()
  if (format === 'txt') {
    return { title: reference.title, blob: new Blob(parts, { type: TEXT_MIME }), format }
  }
  const blob = buildStoryExportBlob({ id: storyId, title: reference.title, volumes: bookVolumes }, format)
  return { title: reference.title, blob, format }
}

import { normalizeTitle, STORY_TITLE_LIMIT, type ChapterMetadata } from '../../shared/contracts'
import { CHAPTER_MAX_BYTES, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument, type ProseDocument } from '../../shared/document'
import type { RecoveryDraft } from './recovery'

export type CopyRequest = { id: string; title: string; schemaVersion: number; content: ProseDocument }
export type SubmitCopy = (body: CopyRequest) => Promise<ChapterMetadata>
export const TEXT_MIME = 'text/plain;charset=utf-8'

export function copyTitle(title: string, suffix: string) {
  const label = ` (${suffix})`
  return Array.from(title).slice(0, STORY_TITLE_LIMIT - Array.from(label).length).join('').trimEnd() + label
}

export function copyRequest(draft: RecoveryDraft, attempt: { id: string; title: string }): CopyRequest | undefined {
  if (draft.schemaVersion !== DOCUMENT_SCHEMA_VERSION || normalizeTitle(attempt.title) !== attempt.title ||
      !validateDocument(draft.content) || measureBytes(JSON.stringify(draft.content)) > CHAPTER_MAX_BYTES) return
  return { ...attempt, schemaVersion: draft.schemaVersion, content: draft.content }
}

export function plainText(title: string, content: ProseDocument) {
  const parts = content.content.map((block) => block.content?.map((node) => node.type === 'hardBreak' ? '\n' : node.text).join('') ?? '')
  return `${title}\n\n${parts.join('\n\n')}\n`
}

export function chapterTextBlob(title: string, content: ProseDocument) {
  return new Blob([plainText(title, content)], { type: TEXT_MIME })
}

export function portableFileName(title: string, extension: string) {
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '-').trim()
  let prefix = ''
  let bytes = 0
  for (const character of Array.from(safe).slice(0, 100)) {
    bytes += measureBytes(character)
    if (bytes > 240) break
    prefix += character
  }
  const name = prefix.replace(/[. ]+$/, '') || 'Inku'
  // Windows treats these names (including names with extensions) as devices.
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)
  return `${reserved ? '_' : ''}${name}.${extension}`
}

export function textFileName(title: string) {
  return portableFileName(title, 'txt')
}

import { normalizeTitle, STORY_TITLE_LIMIT, type ChapterMetadata } from '../../shared/contracts'
import { CHAPTER_MAX_BYTES, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument, type ProseDocument } from '../../shared/document'
import type { RecoveryDraft } from './recovery'

export type CopyRequest = { id: string; title: string; schemaVersion: number; content: ProseDocument }
export type SubmitCopy = (body: CopyRequest) => Promise<ChapterMetadata>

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

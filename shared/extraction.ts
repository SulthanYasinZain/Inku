import type { DeckKind } from './decks'

export const EXTRACTION_CANDIDATE_LIMIT = 5
// Serialized [{id, text}] excerpts sent to the model stay within the same
// 19,200 UTF-8 byte budget as continuation context.
export const EXTRACTION_PAYLOAD_LIMIT = 19_200

export type ExtractionRequest = {
  storyId: string
  volumeId: string
  chapterId: string
  chapterVersion: number
  language: 'id' | 'en'
}

/**
 * A candidate the writer can review before approval. The quote is never model
 * text: the server reconstructs it verbatim from a passage alias it sent, so
 * it is always an exact substring of the saved chapter and always contains
 * the name literally.
 */
export type ExtractionCandidate = {
  kind: DeckKind
  name: string
  summary: string
  quote: string
}

export type ExtractionResult = {
  version: number
  /** True when a bounded payload omitted saved chapter text. */
  partialContext: boolean
  candidates: ExtractionCandidate[]
}

/** The model-facing shape; the server keeps block coordinates separately. */
export type ExtractionPassage = { id: string; text: string }

/** Raw model candidate shape. Anything beyond this is rejected, never trusted. */
export type ExtractionModelCandidate = {
  kind: DeckKind
  name: string
  summary: string
  passageId: string
}

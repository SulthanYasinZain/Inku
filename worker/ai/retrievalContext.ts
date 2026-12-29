import type { RetrievalContext, RetrievalSource } from '../../shared/retrieval'
import { selectRetrievedContext } from '../../shared/retrieval'

export type RetrievalQuery = { language: 'en' | 'id'; currentText: string; sources: RetrievalSource[] }

/**
 * Builds the bounded, reviewable retrieval context for Help me continue V2.
 * This adapter deliberately does not call AI or read D1: its caller supplies
 * only owner-checked, current writer-approved sources.
 */
export function buildRetrievalContext(input: RetrievalQuery): RetrievalContext {
  return selectRetrievedContext(input.currentText, {
    sources: input.sources,
    maxSources: 12,
    maxBytes: 19_200,
  })
}

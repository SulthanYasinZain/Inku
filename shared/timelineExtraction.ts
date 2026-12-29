import { DECK_NAME_LIMIT } from './decks'
import type { TimelineEvent } from './timeline'

export const TIMELINE_LABEL_LIMIT = DECK_NAME_LIMIT
export const TIMELINE_TERM_LIMIT = 120
export const TIMELINE_QUOTE_LIMIT = 1000
export type TimelineCandidate = { label: string; openingTerms: string[]; resolutionTerms: string[]; passageId: string }
export type TimelinePassage = { id: string; text: string }

function exact(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value)!==Object.prototype) return
  if (Reflect.ownKeys(value).length!==keys.length || keys.some((key)=>!Object.hasOwn(value,key))) return
  return value as Record<string, unknown>
}
function text(value: unknown, limit: number) { if(typeof value!=='string') return; const result=value.trim(); if(result && Array.from(result).length<=limit && !/[\u0000\uD800-\uDFFF]/u.test(result)) return result }
function terms(value: unknown) { if(!Array.isArray(value)||!value.length||value.length>4) return; const result=value.map((term)=>text(term,TIMELINE_TERM_LIMIT)); if(result.some((term)=>!term)) return; return result as string[] }

/** Parse a model suggestion without accepting its quote; evidence is resolved separately. */
export function parseTimelineCandidate(value: unknown): TimelineCandidate | undefined { const fields=exact(value,['label','openingTerms','resolutionTerms','passageId']); if(!fields) return; const label=text(fields.label,TIMELINE_LABEL_LIMIT); const openingTerms=terms(fields.openingTerms); const resolutionTerms=terms(fields.resolutionTerms); const passageId=text(fields.passageId,64); if(!label||!openingTerms||!resolutionTerms||!passageId) return; return {label,openingTerms,resolutionTerms,passageId} }
export function resolveTimelineEvidence(candidate: TimelineCandidate, passages: TimelinePassage[]): string | undefined { const passage=passages.find((item)=>item.id===candidate.passageId); const quote=passage&&text(passage.text,TIMELINE_QUOTE_LIMIT); if(!quote) return; return quote }
export function candidateToTimelineEvent(candidate: TimelineCandidate, evidence: string, placement: Pick<TimelineEvent,'id'|'chapterId'|'volumePosition'|'chapterPosition'|'anchorOffset'>): TimelineEvent { return {...placement,label:candidate.label,sourceId:candidate.passageId,sourceQuote:evidence,sourceStale:false} }

import type { ProseDocument } from './document'

export type ContinuityFact = {
  id: string
  label: string
  expectedTerms: string[]
  conflictingTerms?: string[]
  sourceId: string
  sourceQuote: string
  sourceStale: boolean
}
export type ContinuityIssueKind = 'stale-source' | 'conflicting-term' | 'unverified'
export type ContinuityIssue = { id: string; factId: string; kind: ContinuityIssueKind; label: string; detail: string; evidence: string | null; sourceId: string }
export type ContinuityReport = { issues: ContinuityIssue[]; checkedFacts: number; checkedCharacters: number }

function proseText(doc: ProseDocument) { return doc.content.map((block) => block.content?.map((node) => node.type === 'text' ? node.text : '\n').join('') ?? '').join('\n') }
function normalized(value: string) { return value.toLocaleLowerCase().normalize('NFC') }
function evidence(text: string, term: string) { const i=normalized(text).indexOf(normalized(term)); return i<0?null:text.slice(Math.max(0,i-60),Math.min(text.length,i+term.length+60)) }

/**
 * Conservative, review-only checks over writer-supplied facts. It never
 * declares canon, rewrites prose, or treats a missing term as proof of error.
 */
export function checkContinuity(doc: ProseDocument, facts: ContinuityFact[]): ContinuityReport {
  const text=proseText(doc); const lower=normalized(text); const issues: ContinuityIssue[]=[]
  for (const fact of facts) {
    if (fact.sourceStale) { issues.push({id:`${fact.id}:stale`,factId:fact.id,kind:'stale-source',label:fact.label,detail:'The supporting source changed after this fact was recorded. Review it before relying on it.',evidence:null,sourceId:fact.sourceId}) }
    const expected=fact.expectedTerms.filter((term)=>term.trim() && lower.includes(normalized(term)))
    if (!expected.length && fact.expectedTerms.some((term)=>term.trim())) issues.push({id:`${fact.id}:unverified`,factId:fact.id,kind:'unverified',label:fact.label,detail:'The current chapter does not contain the expected term. This is a review prompt, not proof that the fact is wrong.',evidence:null,sourceId:fact.sourceId})
    for (const term of fact.conflictingTerms ?? []) { if (term.trim() && lower.includes(normalized(term))) issues.push({id:`${fact.id}:conflict:${normalized(term)}`,factId:fact.id,kind:'conflicting-term',label:fact.label,detail:`The current chapter contains a term marked as conflicting with this fact: ${term}. Review the passage.`,evidence:evidence(text,term),sourceId:fact.sourceId}) }
  }
  return {issues,checkedFacts:facts.length,checkedCharacters:text.length}
}

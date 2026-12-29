import type { ProseDocument } from './document'

export type PlotThread = {
  id: string
  label: string
  openingTerms: string[]
  resolutionTerms: string[]
  sourceId: string
  sourceStale: boolean
}
export type PlotThreadStatus = 'open' | 'resolved' | 'unmentioned' | 'stale-source'
export type PlotThreadResult = { id: string; label: string; status: PlotThreadStatus; sourceId: string; evidence: string | null }
export type PlotThreadReport = { threads: PlotThreadResult[]; checkedDocuments: number; checkedCharacters: number }
export type PlotDocument = { id: string; version: number; content: ProseDocument }

function textOf(doc: ProseDocument) { return doc.content.map((block) => block.content?.map((node) => node.type === 'text' ? node.text : '\n').join('') ?? '').join('\n') }
function normalized(value: string) { return value.toLocaleLowerCase().normalize('NFC') }
function findEvidence(text: string, terms: string[]) { for (const term of terms) { if (!term.trim()) continue; const index=normalized(text).indexOf(normalized(term)); if (index>=0) return text.slice(Math.max(0,index-60),Math.min(text.length,index+term.length+60)) } return null }

/**
 * Review-only plot-thread tracking from writer-defined terms. The checker
 * does not infer a thread, call AI, establish canon, or edit a document.
 */
export function trackPlotThreads(documents: PlotDocument[], threads: PlotThread[]): PlotThreadReport {
  const text=documents.map((document)=>textOf(document.content)).join('\n'); const lower=normalized(text)
  const results=threads.map((thread)=>{
    if (thread.sourceStale) return {id:thread.id,label:thread.label,status:'stale-source' as const,sourceId:thread.sourceId,evidence:null}
    const resolved=thread.resolutionTerms.some((term)=>term.trim() && lower.includes(normalized(term)))
    const opened=thread.openingTerms.some((term)=>term.trim() && lower.includes(normalized(term)))
    const status=resolved ? 'resolved' as const : opened ? 'open' as const : 'unmentioned' as const
    return {id:thread.id,label:thread.label,status,sourceId:thread.sourceId,evidence:findEvidence(text,resolved?thread.resolutionTerms:opened?thread.openingTerms:[])}
  })
  return {threads:results,checkedDocuments:documents.length,checkedCharacters:text.length}
}

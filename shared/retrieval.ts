import { measureBytes } from './document'

export type RetrievalSourceKind = 'chapter-summary' | 'volume-summary' | 'mention'
export type RetrievalSource = { id: string; version: string; kind: RetrievalSourceKind; text: string; stale: boolean }
export type RetrievedSource = RetrievalSource & { score: number }
export type RetrievalContext = { sources: RetrievedSource[]; partial: boolean; bytes: number }

const stopWords = new Set(['a','an','and','are','as','at','be','by','for','from','had','has','he','her','his','i','if','in','is','it','its','me','my','of','on','or','she','that','the','their','them','then','there','this','to','was','we','were','with','you','ada','akan','aku','dari','dan','dengan','di','ia','itu','ke','kalau','kamu','yang','sudah','telah','untuk'])
function tokens(text: string) { return new Set((text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((token) => token.length > 1 && !stopWords.has(token))) }
function score(query: Set<string>, text: string) { const words=tokens(text); if (!query.size || !words.size) return 0; let overlap=0; for (const token of query) if (words.has(token)) overlap++; return overlap/Math.sqrt(query.size*words.size) }

/** Select only writer-approved, current sources for a bounded context payload. */
export function selectRetrievedContext(query: string, input: { sources: RetrievalSource[]; maxSources?: number; maxBytes?: number }): RetrievalContext {
  const maxSources=input.maxSources ?? 12; const maxBytes=input.maxBytes ?? 19200; const queryWords=tokens(query)
  const ranked=input.sources.filter((source)=>!source.stale && source.text.trim()).map((source)=>({...source,score:score(queryWords,source.text)})).filter((source)=>source.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))
  const selected: RetrievedSource[]=[]; let bytes=2; let partial=ranked.length>maxSources
  for (const source of ranked) { if (selected.length>=maxSources) { partial=true; break }; const next=[...selected,{...source}]; const size=measureBytes(JSON.stringify(next.map(({id,version,kind,text,score})=>({id,version,kind,text,score})))); if (size>maxBytes) { partial=true; break }; selected.push(source); bytes=size }
  return {sources:selected,partial,bytes}
}

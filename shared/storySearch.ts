export type StorySearchKind = 'deck' | 'chapter-summary' | 'volume-summary' | 'passage'
export type StorySearchRecord = { id: string; kind: StorySearchKind; title: string; text: string; version: string; stale: boolean }
export type StorySearchResult = StorySearchRecord & { score: number; snippet: string }

const stopWords = new Set(['a','an','and','are','as','at','be','by','for','from','had','has','he','her','his','i','if','in','is','it','its','me','my','of','on','or','she','that','the','their','them','then','there','this','to','was','we','were','with','you','ada','akan','aku','dari','dan','dengan','di','ia','itu','ke','kalau','kamu','yang','sudah','telah','untuk'])
function normalize(text: string) { return text.toLocaleLowerCase().normalize('NFC') }
function terms(text: string) { return new Set((normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((term) => term.length > 1 && !stopWords.has(term))) }
function snippet(text: string, query: string) { const i=normalize(text).indexOf(normalize(query)); if (i<0) return text.slice(0,160); return text.slice(Math.max(0,i-60),Math.min(text.length,i+query.length+100)) }
function score(query: string, record: StorySearchRecord) { const q=terms(query); const d=terms(record.title+' '+record.text); let overlap=0; for (const term of q) if (d.has(term)) overlap++; const base=q.size&&d.size?overlap/Math.sqrt(q.size*d.size):0; const phrase=normalize(record.title+' '+record.text).includes(normalize(query.trim()))?0.5:0; return base+phrase }

/** Search stable, owner-scoped records supplied by the caller; stale records never rank. */
export function searchStory(query: string, records: StorySearchRecord[], limit=20): StorySearchResult[] { const clean=query.trim(); if (!clean || limit<=0) return []; return records.filter((record)=>!record.stale && record.text.trim()).map((record)=>({...record,score:score(clean,record),snippet:snippet(record.text,clean)})).filter((record)=>record.score>0).sort((a,b)=>b.score-a.score||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id)).slice(0,limit) }

export type TimelineEvent = {
  id: string
  label: string
  chapterId: string
  volumePosition: number
  chapterPosition: number
  anchorOffset: number | null
  sourceId: string
  sourceQuote: string
  sourceStale: boolean
  reviewState?: 'open' | 'resolved'
  threadId?: string
  timelineRole?: 'opening' | 'resolution'
}
export type OrderedTimelineEvent = TimelineEvent & { order: number }

/** Stable writer-defined ordering; no calendar date or AI inference is assumed. */
export function orderTimelineEvents(events: TimelineEvent[]): OrderedTimelineEvent[] {
  return [...events].sort((a,b)=>a.volumePosition-b.volumePosition||a.chapterPosition-b.chapterPosition||(a.anchorOffset??Number.MAX_SAFE_INTEGER)-(b.anchorOffset??Number.MAX_SAFE_INTEGER)||a.id.localeCompare(b.id)).map((event,index)=>({...event,order:index+1}))
}

export function timelineSourceStatus(event: TimelineEvent): 'current' | 'stale' { return event.sourceStale ? 'stale' : 'current' }

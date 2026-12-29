import type { OrderedTimelineEvent } from './timeline'

export type TimelineFilter = 'all' | 'open' | 'resolved' | 'stale'
export type TimelineRow = OrderedTimelineEvent & { status: 'current' | 'stale'; volumeLabel: string; chapterLabel: string }
export type TimelineGroup = { volumePosition: number; label: string; rows: TimelineRow[] }

export function buildTimelineWorkspace(events: OrderedTimelineEvent[], filter: TimelineFilter = 'all'): TimelineGroup[] {
  const rows=events.filter((event)=>filter==='all'||(filter==='stale'?event.sourceStale:event.reviewState===filter)).map((event)=>({...event,status:event.sourceStale?'stale' as const:'current' as const,volumeLabel:`Volume ${event.volumePosition}`,chapterLabel:`Chapter ${event.chapterPosition}`}))
  const groups=new Map<number,TimelineGroup>()
  for(const row of rows){let group=groups.get(row.volumePosition);if(!group){group={volumePosition:row.volumePosition,label:row.volumeLabel,rows:[]};groups.set(row.volumePosition,group)}group.rows.push(row)}
  return [...groups.values()].sort((a,b)=>a.volumePosition-b.volumePosition)
}

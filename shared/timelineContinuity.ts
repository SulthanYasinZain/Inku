import type { OrderedTimelineEvent } from './timeline'

export type TimelineContinuityIssueKind = 'stale-source' | 'duplicate-anchor' | 'resolution-before-opening'
export type TimelineContinuityIssue = { id: string; kind: TimelineContinuityIssueKind; eventIds: string[]; detail: string }

/** Conservative checks only; event order is observed, never rewritten. */
export function checkTimelineContinuity(events: OrderedTimelineEvent[]): TimelineContinuityIssue[] {
  const issues: TimelineContinuityIssue[] = []
  for (const event of events) if (event.sourceStale) issues.push({ id: event.id + ':stale', kind: 'stale-source', eventIds: [event.id], detail: 'The event source changed and needs review.' })
  const anchors = new Map<string, string>()
  for (const event of events) if (event.anchorOffset !== null) {
    const key = event.chapterId + ':' + event.anchorOffset
    const previous = anchors.get(key)
    if (previous) issues.push({ id: previous + ':' + event.id + ':anchor', kind: 'duplicate-anchor', eventIds: [previous, event.id], detail: 'Two events share the same chapter anchor. Review whether they are distinct.' })
    else anchors.set(key, event.id)
  }
  const threads = new Map<string, OrderedTimelineEvent[]>()
  for (const event of events) if (event.threadId) {
    const list = threads.get(event.threadId) ?? []
    list.push(event)
    threads.set(event.threadId, list)
  }
  for (const [threadId, list] of threads) {
    const opening = list.findIndex((event) => event.timelineRole === 'opening')
    const resolution = list.findIndex((event) => event.timelineRole === 'resolution')
    if (resolution >= 0 && (opening < 0 || resolution < opening)) issues.push({
      id: threadId + ':order', kind: 'resolution-before-opening',
      eventIds: list.filter((event) => event.timelineRole === 'resolution' || event.timelineRole === 'opening').map((event) => event.id),
      detail: 'A resolution appears before its opening event. Review the ordering.',
    })
  }
  return issues
}

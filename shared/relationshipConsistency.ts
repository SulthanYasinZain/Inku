import type { GraphEdge, RelationshipGraph } from './relationshipGraph'

export type RelationshipConsistencyIssueKind = 'stale-node' | 'duplicate-relationship' | 'missing-endpoint' | 'self-relationship'

export type RelationshipConsistencyIssue = {
  id: string
  kind: RelationshipConsistencyIssueKind
  edgeIds: string[]
  nodeIds: string[]
  detail: string
}

function normalizeLabel(label: string) {
  return label.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

function uniqueSorted(values: Iterable<string>) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

/** Review-only checks; never edits relationships, infers labels, or changes canon. */
export function checkRelationshipConsistency(graph: RelationshipGraph): RelationshipConsistencyIssue[] {
  const issues: RelationshipConsistencyIssue[] = []
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const groups = new Map<string, GraphEdge[]>()

  for (const edge of graph.edges) {
    const missing = [edge.sourceId, edge.targetId].filter((id) => !nodes.has(id))
    if (missing.length) {
      issues.push({
        id: edge.id + ':missing',
        kind: 'missing-endpoint',
        edgeIds: [edge.id],
        nodeIds: uniqueSorted(missing),
        detail: 'A relationship points to a note that is not in this story.',
      })
      continue
    }

    if (edge.sourceId === edge.targetId) {
      issues.push({
        id: edge.id + ':self',
        kind: 'self-relationship',
        edgeIds: [edge.id],
        nodeIds: [edge.sourceId],
        detail: 'A relationship connects a note to itself. Review whether it is intentional.',
      })
    }

    const key = edge.sourceId + '\u0000' + edge.targetId + '\u0000' + normalizeLabel(edge.label)
    const group = groups.get(key)
    if (group) group.push(edge)
    else groups.set(key, [edge])
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue
    const first = group[0]
    issues.push({
      id: 'duplicate:' + first.sourceId + ':' + first.targetId + ':' + normalizeLabel(first.label),
      kind: 'duplicate-relationship',
      edgeIds: uniqueSorted(group.map((edge) => edge.id)),
      nodeIds: uniqueSorted([first.sourceId, first.targetId]),
      detail: 'More than one relationship connects the same notes with the same label.',
    })
  }

  const incident = new Map<string, string[]>()
  for (const edge of graph.edges) {
    for (const id of new Set([edge.sourceId, edge.targetId])) {
      if (!nodes.has(id)) continue
      const list = incident.get(id) ?? []
      list.push(edge.id)
      incident.set(id, list)
    }
  }
  for (const node of nodes.values()) {
    if (!node.stale || !incident.has(node.id)) continue
    issues.push({
      id: 'stale:' + node.id,
      kind: 'stale-node',
      edgeIds: uniqueSorted(incident.get(node.id) ?? []),
      nodeIds: [node.id],
      detail: 'This note changed after its relationships were saved; review them before relying on them.',
    })
  }

  return issues.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
}

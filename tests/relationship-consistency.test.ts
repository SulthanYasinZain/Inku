import { describe, expect, it } from 'vitest'
import { checkRelationshipConsistency } from '../shared/relationshipConsistency'
import type { RelationshipGraph } from '../shared/relationshipGraph'

function graph(stale = false): RelationshipGraph {
  return {
    nodes: [
      { id: 'a', name: 'Mara', kind: 'character', stale },
      { id: 'b', name: 'Bell', kind: 'item', stale: false },
      { id: 'c', name: 'Harbor', kind: 'location', stale: false },
    ],
    edges: [
      { id: 'e1', sourceId: 'a', targetId: 'b', label: 'keeps' },
    ],
  }
}

describe('M39 relationship consistency review', () => {
  it('flags duplicate relationships after normalizing case and whitespace', () => {
    const input: RelationshipGraph = {
      ...graph(),
      edges: [
        { id: 'e2', sourceId: 'a', targetId: 'b', label: '  Keeps  ' },
        { id: 'e1', sourceId: 'a', targetId: 'b', label: 'keeps' },
        { id: 'e3', sourceId: 'b', targetId: 'a', label: 'keeps' },
      ],
    }
    const issues = checkRelationshipConsistency(input)
    const duplicate = issues.find((issue) => issue.kind === 'duplicate-relationship')
    expect(duplicate?.edgeIds).toEqual(['e1', 'e2'])
    expect(duplicate?.nodeIds).toEqual(['a', 'b'])
    expect(issues.filter((issue) => issue.kind === 'duplicate-relationship')).toHaveLength(1)
  })

  it('flags stale notes only when they participate in relationships', () => {
    const staleInput: RelationshipGraph = {
      ...graph(true),
      nodes: [...graph(true).nodes, { id: 'd', name: 'Unused', kind: 'character', stale: true }],
    }
    const issues = checkRelationshipConsistency(staleInput)
    const stale = issues.filter((issue) => issue.kind === 'stale-node')
    expect(stale).toHaveLength(1)
    expect(stale[0]).toMatchObject({ id: 'stale:a', nodeIds: ['a'], edgeIds: ['e1'] })
  })

  it('flags malformed relationships without throwing or mutating input', () => {
    const input: RelationshipGraph = {
      ...graph(),
      edges: [
        ...graph().edges,
        { id: 'e2', sourceId: 'a', targetId: 'a', label: 'mirrors' },
        { id: 'e3', sourceId: 'a', targetId: 'missing', label: 'knows' },
      ],
    }
    const before = JSON.stringify(input)
    const issues = checkRelationshipConsistency(input)
    expect(issues.map((issue) => issue.kind)).toEqual(expect.arrayContaining(['missing-endpoint', 'self-relationship']))
    expect(issues.find((issue) => issue.kind === 'missing-endpoint')?.nodeIds).toEqual(['missing'])
    expect(issues.find((issue) => issue.kind === 'self-relationship')?.edgeIds).toEqual(['e2'])
    expect(JSON.stringify(input)).toBe(before)
  })

  it('returns deterministic issue ordering and no findings for a clean graph', () => {
    expect(checkRelationshipConsistency(graph())).toEqual([])
    const input: RelationshipGraph = {
      ...graph(true),
      edges: [
        { id: 'e2', sourceId: 'a', targetId: 'b', label: 'keeps' },
        { id: 'e1', sourceId: 'a', targetId: 'b', label: 'keeps' },
        { id: 'e3', sourceId: 'a', targetId: 'a', label: 'mirrors' },
      ],
    }
    const first = checkRelationshipConsistency(input).map((issue) => issue.id)
    const second = checkRelationshipConsistency(input).map((issue) => issue.id)
    expect(first).toEqual(second)
    expect(first).toEqual([...first].sort())
  })
})

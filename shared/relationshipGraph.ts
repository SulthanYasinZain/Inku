export type GraphNode = { id: string; name: string; kind: 'character' | 'item' | 'location'; stale: boolean }
export type GraphEdge = { id: string; sourceId: string; targetId: string; label: string }
export type RelationshipGraph = { nodes: GraphNode[]; edges: GraphEdge[] }

/** Build a deterministic graph from owner-checked deck records; no inference or writes. */
export function buildRelationshipGraph(nodes: GraphNode[], edges: GraphEdge[]): RelationshipGraph {
  const known=new Set(nodes.map((node)=>node.id)); const cleanNodes=[...nodes].filter((node)=>node.id&&node.name.trim()).sort((a,b)=>a.id.localeCompare(b.id)); const cleanEdges=[...edges].filter((edge)=>known.has(edge.sourceId)&&known.has(edge.targetId)&&edge.sourceId!==edge.targetId&&edge.label.trim()).sort((a,b)=>a.id.localeCompare(b.id)); return {nodes:cleanNodes,edges:cleanEdges}
}
export function graphNeighbors(graph: RelationshipGraph, nodeId: string): string[] { const ids=new Set<string>(); for(const edge of graph.edges){if(edge.sourceId===nodeId)ids.add(edge.targetId);if(edge.targetId===nodeId)ids.add(edge.sourceId)} return [...ids].sort() }
export function graphComponents(graph: RelationshipGraph): string[][] { const seen=new Set<string>(); const result:string[][]=[]; for(const node of graph.nodes){if(seen.has(node.id))continue;const component:string[]=[];const queue=[node.id];seen.add(node.id);while(queue.length){const id=queue.shift()!;component.push(id);for(const next of graphNeighbors(graph,id))if(!seen.has(next)){seen.add(next);queue.push(next)}}result.push(component.sort())} return result.sort((a,b)=>a[0].localeCompare(b[0])) }

import * as React from 'react'
import type { Language } from '../i18n'
import type { RelationshipGraph } from '../../shared/relationshipGraph'
import { quietClass } from '../ui'

const copy = {
  en: { title: 'Relationship graph', all: 'All', characters: 'Characters', items: 'Items', locations: 'Locations', empty: 'No relationships to show.', open: 'Open' },
  id: { title: 'Grafik hubungan', all: 'Semua', characters: 'Tokoh', items: 'Benda', locations: 'Lokasi', empty: 'Belum ada hubungan untuk ditampilkan.', open: 'Buka' },
} as const

export function RelationshipGraph({ language, graph, onOpen }: { language: Language; graph: RelationshipGraph; onOpen?: (id: string) => void }) {
  const text = copy[language]
  const [filter, setFilter] = React.useState<'all' | 'character' | 'item' | 'location'>('all')
  const nodes = graph.nodes.filter((node) => filter === 'all' || node.kind === filter)
  const visible = new Set(nodes.map((node) => node.id))
  const edges = graph.edges.filter((edge) => visible.has(edge.sourceId) && visible.has(edge.targetId))
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]))
  return <section aria-labelledby="relationship-graph-title" className="min-w-0">
    <h3 id="relationship-graph-title" className="font-serif text-xl">{text.title}</h3>
    <div role="group" aria-label={text.title} className="mt-3 flex flex-wrap gap-1">
      {(['all', 'character', 'item', 'location'] as const).map((value) => <button key={value} type="button" className={quietClass} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'all' ? text.all : text[value === 'character' ? 'characters' : value === 'item' ? 'items' : 'locations']}</button>)}
    </div>
    {edges.length ? <ul role="list" className="mt-4 divide-y divide-hairline">{edges.map((edge) => <li key={edge.id} className="flex min-w-0 flex-wrap items-center gap-2 py-3 text-sm"><button type="button" className="min-w-0 max-w-full underline underline-offset-4" onClick={() => onOpen?.(edge.sourceId)}>{names.get(edge.sourceId) ?? edge.sourceId}</button><span aria-hidden="true">→</span><button type="button" className="min-w-0 max-w-full underline underline-offset-4" onClick={() => onOpen?.(edge.targetId)}>{names.get(edge.targetId) ?? edge.targetId}</button><span className="text-secondary-ink" dir="auto">{edge.label}</span></li>)}</ul> : <p className="mt-4 text-sm text-secondary-ink">{text.empty}</p>}
  </section>
}

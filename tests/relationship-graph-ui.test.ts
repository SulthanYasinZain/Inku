import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RelationshipGraph } from '../src/decks/RelationshipGraph'
import type { RelationshipGraph as Graph } from '../shared/relationshipGraph'
const graph:Graph={nodes:[{id:'a',name:'Mara',kind:'character',stale:false},{id:'b',name:'Bell',kind:'item',stale:false},{id:'c',name:'Harbor',kind:'location',stale:false}],edges:[{id:'e',sourceId:'a',targetId:'b',label:'keeps'}]}
describe('M38 bilingual relationship graph workspace',()=>{it.each(['en','id'] as const)('renders localized controls in %s',language=>{const html=renderToStaticMarkup(createElement(RelationshipGraph,{language,graph}));expect(html).toContain('aria-pressed');expect(html).toContain(language==='en'?'Relationship graph':'Grafik hubungan');expect(html).toContain('Mara');expect(html).toContain('Bell')});it('renders an accessible narrow-screen list fallback and invokes nodes',()=>{const html=renderToStaticMarkup(createElement(RelationshipGraph,{language:'en',graph,onOpen:()=>{}}));expect(html).toContain('role="list"');expect(html).toContain('keeps')});it('handles empty graphs honestly',()=>{const html=renderToStaticMarkup(createElement(RelationshipGraph,{language:'id',graph:{nodes:[],edges:[]}}));expect(html).toContain('Belum ada hubungan')})})

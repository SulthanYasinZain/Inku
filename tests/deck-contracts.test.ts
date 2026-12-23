import { describe, expect, it, vi } from 'vitest'
import {
  DECK_BODY_LIMIT, DECK_DETAIL_LIMIT, DECK_FIELDS, DECK_KINDS, DECK_LINK_LIMIT,
  DECK_NAME_LIMIT, DECK_SUMMARY_LIMIT, isDeckKind, parseDeckDelete, parseDeckDraft,
  parseDeckLink, parseDeckUpdate,
} from '../shared/decks'

const draft = { kind: 'character', name: 'Mira', summary: '', details: {} }
const targetId = 'd9428888-122b-4a18-ae35-a4132c2f39c0'
const astral = String.fromCodePoint(0x1f680)

describe('deck contracts', () => {
  it('publishes the supported kinds, fields, and limits', () => {
    expect(DECK_KINDS).toEqual(['character', 'item', 'location'])
    expect(DECK_FIELDS).toEqual({
      character: ['aliases', 'appearance', 'personality', 'motivations', 'relationships'],
      item: ['properties', 'ownership', 'significance'],
      location: ['description', 'connections'],
    })
    expect([DECK_NAME_LIMIT, DECK_SUMMARY_LIMIT, DECK_DETAIL_LIMIT, DECK_LINK_LIMIT, DECK_BODY_LIMIT])
      .toEqual([120, 600, 2000, 100, 65536])
    expect(DECK_KINDS.every(isDeckKind)).toBe(true)
    for (const value of ['toString', 'constructor', 'Character', ' character ', null, 0]) {
      expect(isDeckKind(value)).toBe(false)
    }
  })

  it.each(DECK_KINDS)('trims %s drafts and omits blank details', (kind) => {
    const [field, blank] = DECK_FIELDS[kind]
    expect(parseDeckDraft({
      kind, name: '  Mira  ', summary: ' \n ', details: { [field]: '  detail ', [blank]: '  ' },
    })).toEqual({ kind, name: 'Mira', summary: '', details: { [field]: 'detail' } })
  })

  it('requires exactly the draft shape and kind-specific string details', () => {
    for (const value of [
      null, [], 'draft', {}, { ...draft, kind: 'other' }, { ...draft, name: ' ' },
      { ...draft, name: 10 }, { ...draft, summary: null }, { ...draft, details: [] },
      { ...draft, details: { properties: '' } }, { ...draft, details: { aliases: undefined } },
      { ...draft, details: { aliases: ['M'] } }, { ...draft, extra: 1 }, { ...draft, version: 1 },
    ]) expect(parseDeckDraft(value)).toBeUndefined()

    for (const key of Object.keys(draft)) {
      expect(parseDeckDraft(Object.fromEntries(Object.entries(draft).filter(([field]) => field !== key))))
        .toBeUndefined()
    }
  })

  it('rejects prototypes, hidden properties, symbols, and accessors', () => {
    const getter = vi.fn(() => 'unexpected')
    for (const value of [
      Object.create(draft),
      Object.assign(Object.create(null), draft),
      Object.assign(Object.create({ extra: true }), draft),
      { ...draft, [Symbol('extra')]: 1 },
      { ...draft, details: Object.defineProperty({}, 'aliases', { get: getter, enumerable: true }) },
      { ...draft, details: Object.defineProperty({}, 'aliases', { value: 'hidden' }) },
      { ...draft, details: JSON.parse('{"__proto__":{}}') },
      JSON.parse('{"kind":"character","name":"Mira","summary":"","details":{},"constructor":{}}'),
    ]) expect(parseDeckDraft(value)).toBeUndefined()
    expect(getter).not.toHaveBeenCalled()
  })

  it('counts trimmed Unicode code points at each text limit', () => {
    const name = astral.repeat(DECK_NAME_LIMIT)
    const summary = astral.repeat(DECK_SUMMARY_LIMIT)
    const aliases = astral.repeat(DECK_DETAIL_LIMIT)
    expect(parseDeckDraft({ ...draft, name: ` ${name} `, summary, details: { aliases } }))
      .toEqual({ ...draft, name, summary, details: { aliases } })
    expect(parseDeckDraft({ ...draft, name: name + astral })).toBeUndefined()
    expect(parseDeckDraft({ ...draft, summary: summary + astral })).toBeUndefined()
    expect(parseDeckDraft({ ...draft, details: { aliases: aliases + astral } })).toBeUndefined()
  })

  it('requires a positive safe integer for updates and deletes', () => {
    expect(parseDeckUpdate({ ...draft, version: 1 })).toEqual({ ...draft, version: 1 })
    expect(parseDeckDelete({ version: Number.MAX_SAFE_INTEGER })).toEqual({ version: Number.MAX_SAFE_INTEGER })
    for (const version of [undefined, null, '1', 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseDeckUpdate({ ...draft, version })).toBeUndefined()
      expect(parseDeckDelete({ version })).toBeUndefined()
    }
    expect(parseDeckUpdate({ ...draft, version: 1, id: targetId })).toBeUndefined()
    expect(parseDeckUpdate({ version: 1 })).toBeUndefined()
    expect(parseDeckDelete({ version: 1, ...draft })).toBeUndefined()
  })

  it('requires only a UUID target and a nonblank label within its code point limit', () => {
    const label = astral.repeat(DECK_LINK_LIMIT)
    expect(parseDeckLink({ targetId: ` ${targetId} `, label: ` ${label} ` })).toEqual({ targetId, label })
    for (const value of [
      null, [], { label }, { targetId }, { targetId: 'not-a-uuid', label },
      { targetId, label: '  ' }, { targetId, label: 1 }, { targetId, label: label + astral },
      { targetId, label, sourceId: targetId },
    ]) expect(parseDeckLink(value)).toBeUndefined()
  })
})

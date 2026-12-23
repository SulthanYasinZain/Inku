export const DECK_KINDS = ['character', 'item', 'location'] as const
export type DeckKind = (typeof DECK_KINDS)[number]

export const DECK_FIELDS = {
  character: ['aliases', 'appearance', 'personality', 'motivations', 'relationships'],
  item: ['properties', 'ownership', 'significance'],
  location: ['description', 'connections'],
} as const satisfies Record<DeckKind, readonly string[]>

export const DECK_NAME_LIMIT = 120
export const DECK_SUMMARY_LIMIT = 600
export const DECK_DETAIL_LIMIT = 2000
export const DECK_LINK_LIMIT = 100
export const DECK_BODY_LIMIT = 65536

export type DeckField = (typeof DECK_FIELDS)[DeckKind][number]
export type DeckDetails = Partial<Record<DeckField, string>>
export type DeckDraft = { kind: DeckKind; name: string; summary: string; details: DeckDetails }
export type DeckEntry = DeckDraft & {
  id: string
  storyId: string
  version: number
  createdAt: number
  updatedAt: number
}
export type DeckPage = { entries: DeckEntry[]; nextCursor: string | null }
export type DeckLink = {
  id: string
  sourceId: string
  targetId: string
  label: string
  otherName: string
  otherKind: DeckKind
}

const draftKeys = ['kind', 'name', 'summary', 'details']
const updateKeys = [...draftKeys, 'version']
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function isDeckKind(value: unknown): value is DeckKind {
  return DECK_KINDS.some((kind) => kind === value)
}

// Read only own, enumerable data properties, without invoking getters.
function readFields(value: unknown, allowed?: readonly string[]): Map<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return
  try {
    if (Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return
    const fields = new Map<string, unknown>()
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || (allowed && !allowed.includes(key))) return
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return
      fields.set(key, descriptor.value)
    }
    return fields
  } catch {
    // Reflection can throw on malformed inputs such as revoked proxies.
    return undefined
  }
}

function readText(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (Array.from(text).length <= limit) return text
}

function readVersion(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
}

function readDraft(fields: Map<string, unknown>): DeckDraft | undefined {
  const kind = fields.get('kind')
  const name = readText(fields.get('name'), DECK_NAME_LIMIT)
  const summary = readText(fields.get('summary'), DECK_SUMMARY_LIMIT)
  if (!isDeckKind(kind) || !name || summary === undefined) return

  const allowed: readonly DeckField[] = DECK_FIELDS[kind]
  const rawDetails = readFields(fields.get('details'), allowed)
  if (!rawDetails) return
  const details: DeckDetails = {}
  for (const field of allowed) {
    if (!rawDetails.has(field)) continue
    const text = readText(rawDetails.get(field), DECK_DETAIL_LIMIT)
    if (text === undefined) return
    if (text) details[field] = text
  }
  return { kind, name, summary, details }
}

export function parseDeckDraft(value: unknown): DeckDraft | undefined {
  const fields = readFields(value, draftKeys)
  if (fields) return readDraft(fields)
}

export function parseDeckUpdate(value: unknown): (DeckDraft & { version: number }) | undefined {
  const fields = readFields(value, updateKeys)
  if (!fields) return
  const version = readVersion(fields.get('version'))
  if (version === undefined) return
  const draft = readDraft(fields)
  if (draft) return { ...draft, version }
}

export function parseDeckDelete(value: unknown): { version: number } | undefined {
  const version = readVersion(readFields(value, ['version'])?.get('version'))
  if (version !== undefined) return { version }
}

export function parseDeckLink(value: unknown): { targetId: string; label: string } | undefined {
  const fields = readFields(value, ['targetId', 'label'])
  if (!fields) return
  const targetId = readText(fields.get('targetId'), 36)
  const label = readText(fields.get('label'), DECK_LINK_LIMIT)
  if (targetId && uuid.test(targetId) && label) return { targetId, label }
}

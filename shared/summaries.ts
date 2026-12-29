export const SUMMARY_LIMIT = 1500
export const SUMMARY_BODY_LIMIT = 32768

export type SummaryLanguage = 'en' | 'id'

export type SummaryState = {
  version: number
  text: string
  source: string
  stale: boolean
  included: number
  total: number
}

export type SummaryProposal = {
  version: number
  source: string
  text: string
  partial: boolean
  included: number
  total: number
}

export type SummarySave = { version: number; source: string; text: string }
export type SummaryGenerateRequest = { version: number; source: string; language: SummaryLanguage }

const saveKeys = ['version', 'source', 'text']
const requestKeys = ['version', 'source', 'language']
// A source token is opaque to the client: a chapter version for chapters and
// a compact server fingerprint for volumes. It is never user prose.
const sourcePattern = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,255}$/

// Read only own, enumerable data properties, without invoking getters.
function readFields(value: unknown, allowed: readonly string[]): Map<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return
  try {
    if (Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return
    const fields = new Map<string, unknown>()
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !allowed.includes(key)) return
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

function exactFields(value: unknown, allowed: readonly string[]): Map<string, unknown> | undefined {
  const fields = readFields(value, allowed)
  if (!fields || fields.size !== allowed.length) return
  for (const key of allowed) if (!fields.has(key)) return
  return fields
}

function readVersion(value: unknown): number | undefined {
  // Summary versions start at 0 for a never-saved summary.
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
}

function readSource(value: unknown): string | undefined {
  if (typeof value === 'string' && sourcePattern.test(value)) return value
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (Array.from(text).length > SUMMARY_LIMIT) return
  // Reject NUL and unpaired surrogates, which have no faithful UTF-8 form.
  // Paired surrogates (astral characters such as emoji) remain valid.
  if (/[\0\uD800-\uDFFF]/u.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, ''))) return
  return text
}

function readLanguage(value: unknown): SummaryLanguage | undefined {
  if (value === 'en' || value === 'id') return value
}

/** Parse an explicit save/clear. Empty text clears the summary. */
export function parseSummarySave(value: unknown): SummarySave | undefined {
  const fields = exactFields(value, saveKeys)
  if (!fields) return
  const version = readVersion(fields.get('version'))
  const source = readSource(fields.get('source'))
  const text = cleanText(fields.get('text'))
  if (version === undefined || source === undefined || text === undefined) return
  return { version, source, text }
}

/** Parse a proposal request. Generation never persists its result. */
export function parseSummaryRequest(value: unknown): SummaryGenerateRequest | undefined {
  const fields = exactFields(value, requestKeys)
  if (!fields) return
  const version = readVersion(fields.get('version'))
  const source = readSource(fields.get('source'))
  const language = readLanguage(fields.get('language'))
  if (version === undefined || source === undefined || language === undefined) return
  return { version, source, language }
}

/** Parse strict model output of the exact shape { summary: string }. */
export function parseSummaryOutput(value: unknown): string | undefined {
  const fields = exactFields(value, ['summary'])
  if (!fields) return
  const text = cleanText(fields.get('summary'))
  if (!text) return
  return text
}

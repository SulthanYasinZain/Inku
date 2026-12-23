import { useId } from 'react'
import {
  DECK_DETAIL_LIMIT,
  DECK_FIELDS,
  DECK_NAME_LIMIT,
  DECK_SUMMARY_LIMIT,
  type DeckDraft,
  type DeckField,
  type DeckKind,
} from '../../shared/decks'
import type { Language } from '../i18n'
import { detailClass } from '../ui'

export const deckKinds = {
  id: {
    character: { plural: 'Tokoh', singular: 'Tokoh', add: 'Tambah tokoh', empty: 'Belum ada tokoh.' },
    item: { plural: 'Benda', singular: 'Benda', add: 'Tambah benda', empty: 'Belum ada benda.' },
    location: { plural: 'Lokasi', singular: 'Lokasi', add: 'Tambah lokasi', empty: 'Belum ada lokasi.' },
  },
  en: {
    character: { plural: 'Characters', singular: 'Character', add: 'Add character', empty: 'No characters yet.' },
    item: { plural: 'Items', singular: 'Item', add: 'Add item', empty: 'No items yet.' },
    location: { plural: 'Locations', singular: 'Location', add: 'Add location', empty: 'No locations yet.' },
  },
} satisfies Record<Language, Record<DeckKind, { plural: string; singular: string; add: string; empty: string }>>

const profileCopy = {
  id: {
    name: 'Nama',
    summary: 'Ringkasan (opsional)',
    details: 'Rincian (opsional)',
    required: 'Isi nama.',
    tooLong: (limit: number) => `Gunakan paling banyak ${limit} karakter.`,
    fields: {
      aliases: ['Nama lain', 'Nama panggilan, gelar, atau nama samaran.'],
      appearance: ['Penampilan', 'Ciri fisik, pakaian, atau gerak khas.'],
      personality: ['Kepribadian', 'Sifat dan kebiasaan yang menonjol.'],
      motivations: ['Motivasi', 'Apa yang diinginkan tokoh ini, dan mengapa?'],
      relationships: ['Hubungan', 'Siapa yang dekat dengan tokoh ini atau menjadi lawannya?'],
      properties: ['Ciri dan fungsi', 'Seperti apa bendanya, dan apa kegunaannya?'],
      ownership: ['Kepemilikan', 'Siapa yang memiliki atau membawa benda ini?'],
      significance: ['Makna', 'Mengapa benda ini penting dalam cerita?'],
      description: ['Deskripsi', 'Seperti apa suasana di tempat ini?'],
      connections: ['Tempat dan peristiwa terkait', 'Misalnya, rute menuju lokasi ini atau kejadian yang mengubahnya.'],
    },
  },
  en: {
    name: 'Name',
    summary: 'Summary (optional)',
    details: 'Details (optional)',
    required: 'Enter a name.',
    tooLong: (limit: number) => `Use no more than ${limit} characters.`,
    fields: {
      aliases: ['Other names', 'Nicknames, titles, or assumed names.'],
      appearance: ['Appearance', 'Physical features, clothing, or distinctive gestures.'],
      personality: ['Personality', 'Traits and habits that stand out.'],
      motivations: ['Motivations', 'What does this character want, and why?'],
      relationships: ['Relationships', 'Who is close to this character or stands in their way?'],
      properties: ['Properties', 'What is it like, and what can it do?'],
      ownership: ['Ownership', 'Who owns or carries this item?'],
      significance: ['Significance', 'Why does this item matter to the story?'],
      description: ['Description', 'What does it feel like to be here?'],
      connections: ['Related places and events', 'For example, a route here or a turning point in its history.'],
    },
  },
} satisfies Record<Language, {
  name: string
  summary: string
  details: string
  required: string
  tooLong: (limit: number) => string
  fields: Record<DeckField, [label: string, hint: string]>
}>

function ProfileField({ language, label, value, limit, onChange, disabled, hint, required = false }: {
  language: Language
  label: string
  value: string
  limit: number
  onChange: (value: string) => void
  disabled: boolean
  hint?: string
  required?: boolean
}) {
  const id = useId()
  const text = profileCopy[language]
  const trimmed = value.trim()
  const error = Array.from(trimmed).length > limit ? text.tooLong(limit) : ''
  const props = {
    id,
    value,
    disabled,
    dir: 'auto',
    'aria-invalid': error ? true : undefined,
    'aria-describedby': [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined,
    className: 'block min-h-tap min-w-0 w-full rounded-md border border-muted bg-surface px-3 py-2 text-ink disabled:bg-raised',
    // Keep the original draft intact and use the same trimmed code-point limits as the server.
    ref: (node: HTMLInputElement | HTMLTextAreaElement | null) => {
      node?.setCustomValidity(error || (required && !trimmed ? text.required : ''))
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      {hint && <p id={`${id}-hint`} className={detailClass}>{hint}</p>}
      {required
        ? <input {...props} required />
        : <textarea {...props} rows={2} className={`${props.className} resize-y`} />}
      {error && <p id={`${id}-error`} className={detailClass} role="alert">{error}</p>}
    </div>
  )
}

export function DeckProfile({ language, value, onChange, disabled }: {
  language: Language
  value: DeckDraft
  onChange: (value: DeckDraft) => void
  disabled: boolean
}) {
  const text = profileCopy[language]
  return (
    <div className="grid min-w-0 gap-6">
      <div className="grid min-w-0 gap-4">
        <ProfileField language={language} label={text.name} value={value.name} limit={DECK_NAME_LIMIT}
          onChange={(name) => onChange({ ...value, name })} disabled={disabled} required />
        <ProfileField language={language} label={text.summary} value={value.summary} limit={DECK_SUMMARY_LIMIT}
          onChange={(summary) => onChange({ ...value, summary })} disabled={disabled} />
      </div>
      <fieldset className="min-w-0 border-0 p-0">
        <legend className="mb-3 text-sm font-semibold text-secondary-ink">{text.details}</legend>
        <div className="grid min-w-0 gap-4 border-t border-hairline pt-4">
          {DECK_FIELDS[value.kind].map((field) => {
            const [label, hint] = text.fields[field]
            return (
              <ProfileField key={field} language={language} label={label} hint={hint}
                value={value.details[field] ?? ''} limit={DECK_DETAIL_LIMIT} disabled={disabled}
                onChange={(detail) => onChange({ ...value, details: { ...value.details, [field]: detail } })} />
            )
          })}
        </div>
      </fieldset>
    </div>
  )
}

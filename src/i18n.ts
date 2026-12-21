export const languages = ['id', 'en'] as const
export type Language = (typeof languages)[number]

export const languageLabels = {
  id: { group: 'Bahasa', name: 'Bahasa Indonesia' },
  en: { group: 'Language', name: 'English' },
} satisfies Record<Language, { group: string; name: string }>

export const privacyTitles = { id: 'Privasi', en: 'Privacy' } satisfies Record<Language, string>

const languageKey = 'inku:language'

export function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(languageKey)
    if (saved === 'id' || saved === 'en') return saved
  } catch {
    // Language switching still works if storage is unavailable.
  }
  return navigator.language.startsWith('id') ? 'id' : 'en'
}

export function rememberLanguage(language: Language) {
  try {
    localStorage.setItem(languageKey, language)
  } catch {
    // Keep the selection in memory for the current page.
  }
}

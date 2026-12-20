export const languages = ['id', 'en'] as const
export type Language = (typeof languages)[number]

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

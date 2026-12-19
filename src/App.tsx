import { useEffect, useState } from 'react'

const languages = ['id', 'en'] as const
type Language = (typeof languages)[number]

const copy = {
  id: {
    tagline: 'Teman menulis untuk cerita yang ingin kamu lanjutkan.',
    language: 'Bahasa',
    languageName: 'Bahasa Indonesia',
  },
  en: {
    tagline: 'A writing companion for the stories you want to keep telling.',
    language: 'Language',
    languageName: 'English',
  },
}

export default function App() {
  const [language, setLanguage] = useState<Language>(() =>
    navigator.language.startsWith('id') ? 'id' : 'en',
  )

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  return (
    <div className="grid min-h-svh grid-rows-[1fr_auto_1fr] bg-[#f7f3e9] px-6 py-6 text-[#26362c] selection:bg-[#dce4d2] sm:px-10 sm:py-8">
      <div
        aria-label={copy[language].language}
        role="group"
        className="flex items-center justify-self-end self-start rounded-full border border-[#c7cfc1] p-1"
      >
        {languages.map((option) => (
          <button
            key={option}
            type="button"
            lang={option}
            aria-label={copy[option].languageName}
            aria-pressed={language === option}
            onClick={() => setLanguage(option)}
            className="min-h-9 min-w-10 cursor-pointer rounded-full text-xs font-semibold tracking-wider hover:bg-[#e7ecdf] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#26362c] aria-pressed:bg-[#26362c] aria-pressed:text-[#f7f3e9]"
          >
            {option.toUpperCase()}
          </button>
        ))}
      </div>
      <main className="py-12 text-center">
        <h1 className="font-serif text-7xl leading-none tracking-[-0.04em] sm:text-8xl">
          Inku
        </h1>
        <p className="mx-auto mt-5 max-w-sm text-base leading-relaxed text-balance text-[#4a5c50]">
          {copy[language].tagline}
        </p>
      </main>
    </div>
  )
}

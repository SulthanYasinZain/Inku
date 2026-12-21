import type { ReactNode } from 'react'
import { DotField } from './DotField'
import { privacyTitles, type Language } from './i18n'
import { quietClass } from './ui'

const copy = {
  id: {
    headline: 'Ruang tenang untuk menulis cerita.',
    subline: 'Dari kalimat pertama sampai bab terakhir, lanjutkan cerita dari bagian yang kamu tinggalkan.',
    loginPrivacy: 'Draf pribadimu disimpan di cloud.',
    previewImage: '/landing-preview.webp',
    previewAlt: 'Editor Inku dalam bahasa Indonesia, dengan daftar bab di samping naskah.',
    how: 'Cara kerja',
    steps: [
      'Susun cerita menjadi volume dan bab di perpustakaan pribadimu.',
      'Inku menyimpan tulisanmu secara otomatis. Ekspor naskah sebagai berkas teks biasa.',
      'Jika bantuan AI diaktifkan, minta saran untuk melanjutkan cerita berdasarkan cuplikan drafmu. Kamu yang menentukan bagian mana yang dipakai.',
    ],
    madeBy: 'Dibuat oleh Muhammad Sulthan Yasin Zain.',
    history: 'Dibangun ulang pada 2026 · prototipe awal 2024 oleh Tim Atur Aja',
    pause: 'Jeda animasi',
    resume: 'Lanjutkan animasi',
  },
  en: {
    headline: 'A quiet place to write your story.',
    subline: 'From your first line to the final chapter, pick up where you left off.',
    loginPrivacy: 'Your private drafts are saved to the cloud.',
    previewImage: '/landing-preview-en.webp',
    previewAlt: 'Inku’s English-language editor, with a chapter list beside the manuscript.',
    how: 'How it works',
    steps: [
      'Organize your story into volumes and chapters in your private library.',
      'Inku saves as you write. Export your manuscript as a plain-text file.',
      'If AI assistance is enabled, ask for a continuation based on passages from your draft. You choose what to keep.',
    ],
    madeBy: 'Made by Muhammad Sulthan Yasin Zain.',
    history: 'Rebuilt in 2026 · original 2024 prototype by Tim Atur Aja',
    pause: 'Pause animation',
    resume: 'Resume animation',
  },
}

export function Wordmark({ homeLabel }: { homeLabel?: string }) {
  const mark = (
    <>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      Inku
    </>
  )

  return homeLabel
    ? <a className="landing-wordmark privacy-home" href="/" aria-label={homeLabel}>{mark}</a>
    : <p className="landing-wordmark">{mark}</p>
}

export function Landing({ language, languageSwitch, signInAction }: {
  language: Language
  languageSwitch: ReactNode
  signInAction: ReactNode
}) {
  const text = copy[language]
  const privacy = privacyTitles[language]

  return (
    <>
      <header className="landing-shell landing-header">
        <Wordmark />
        {languageSwitch}
      </header>
      <main>
        <section className="landing-hero" aria-labelledby="landing-headline">
          <div className="landing-hero-copy">
            <h1 id="landing-headline">{text.headline}</h1>
            <p>{text.subline}</p>
            <div className="landing-access">
              {signInAction}
              <p className="landing-privacy-note">{text.loginPrivacy}</p>
              <a href="/privacy" className="landing-public-link">{privacy}</a>
            </div>
          </div>
          <DotField pauseLabel={text.pause} resumeLabel={text.resume} />
        </section>
        <div className="landing-editorial">
          <figure className="landing-preview">
            <img src={text.previewImage} alt={text.previewAlt} width="1600" height="1000" loading="lazy" />
          </figure>
          <section className="landing-how" aria-labelledby="landing-how-heading">
            <h2 id="landing-how-heading">{text.how}</h2>
            <ul role="list">
              {text.steps.map((step) => <li key={step}>{step}</li>)}
            </ul>
          </section>
        </div>
      </main>
      <footer className="landing-footer">
        <div className="landing-shell landing-footer-inner">
          <div>
            <Wordmark />
            <p className="landing-credit">{text.madeBy}<br />{text.history}</p>
          </div>
          <div className="landing-footer-controls">
            {languageSwitch}
            <a href="/privacy" className={`${quietClass} px-2 text-sm underline underline-offset-4`}>{privacy}</a>
          </div>
        </div>
      </footer>
    </>
  )
}

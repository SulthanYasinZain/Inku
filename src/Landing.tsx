import type { ReactNode } from 'react'
import { DotField } from './DotField'

const copy = {
  id: {
    headline: 'Teman menulis yang mengingat ceritamu.',
    subline: 'Lanjutkan cerita yang sudah kamu mulai, dengan detail dari bagian sebelumnya yang muncul saat kamu membutuhkannya.',
    preview: 'Pratinjau segera hadir',
    previewNote: 'Tangkapan layar editor akan ditampilkan di sini.',
    previewAlt: 'Tangkapan layar editor Inku',
    how: 'Cara kerja',
    development: 'Editor dan bantuan menulis masih dalam pengembangan.',
    steps: [
      'Menulis di editor yang tenang.',
      'Minta bantuan saat buntu.',
      'Lihat kutipan dari bagian sebelumnya yang mendasari setiap saran.',
    ],
    madeBy: 'Dibuat oleh Muhammad Sulthan Yasin Zain.',
    history: 'Dibangun ulang pada 2026 · prototipe awal 2024 oleh Tim Atur Aja',
    pause: 'Jeda animasi',
    resume: 'Lanjutkan animasi',
  },
  en: {
    headline: 'A writing companion that remembers your story.',
    subline: 'Pick up the story you started, with details from earlier pages resurfacing when you need them.',
    preview: 'Preview coming soon',
    previewNote: 'The editor screenshot will go here.',
    previewAlt: 'Screenshot of the Inku editor',
    how: 'How it works',
    development: 'The editor and writing assistance are still in development.',
    steps: [
      'Write in a quiet editor.',
      'Ask for help when stuck.',
      'See the earlier passage behind every suggestion.',
    ],
    madeBy: 'Made by Muhammad Sulthan Yasin Zain.',
    history: 'Rebuilt in 2026 · original 2024 prototype by Tim Atur Aja',
    pause: 'Pause animation',
    resume: 'Resume animation',
  },
}

// Add public/landing-preview.webp and set this to '/landing-preview.webp' when the editor is ready.
const PREVIEW_IMAGE: string | null = null

function Wordmark() {
  return (
    <p className="landing-wordmark">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      Inku
    </p>
  )
}

export function Landing({ language, languageSwitch, signInAction, privacyDisclosure }: {
  language: keyof typeof copy
  languageSwitch: ReactNode
  signInAction: ReactNode
  privacyDisclosure: ReactNode
}) {
  const text = copy[language]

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
            {signInAction}
          </div>
          <DotField pauseLabel={text.pause} resumeLabel={text.resume} />
        </section>
        <div className="landing-editorial">
          <figure className="landing-preview">
            {PREVIEW_IMAGE ? (
              <img src={PREVIEW_IMAGE} alt={text.previewAlt} width="1600" height="1000" loading="lazy" />
            ) : (
              <figcaption>
                <p>{text.preview}</p>
                <p>{text.previewNote}</p>
              </figcaption>
            )}
          </figure>
          <section className="landing-how" aria-labelledby="landing-how-heading">
            <div>
              <h2 id="landing-how-heading">{text.how}</h2>
              <p className="landing-development">{text.development}</p>
            </div>
            <ol role="list">
              {text.steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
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
            {privacyDisclosure}
          </div>
        </div>
      </footer>
    </>
  )
}

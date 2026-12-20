import { useEffect, useState, type ReactNode } from 'react'
import { signIn, signOut, useSession } from './auth/auth-client'

const languages = ['id', 'en'] as const
type Language = (typeof languages)[number]

const copy = {
  id: {
    tagline: 'Teman menulis untuk cerita yang ingin kamu lanjutkan.',
    language: 'Bahasa',
    languageName: 'Bahasa Indonesia',
    checkingSession: 'Memeriksa sesi…',
    sessionError: 'Sesi tidak dapat diperiksa.',
    retry: 'Coba lagi',
    privacy: 'Privasi',
    loginPrivacy: 'Kamu masuk dengan akun Google. Alamat emailmu ditampilkan di perpustakaan.',
    checkingGoogle: 'Memeriksa akses masuk…',
    googleUnavailable: 'Login dengan Google belum dikonfigurasi.',
    configError: 'Akses masuk dengan Google tidak dapat diperiksa.',
    googleSignIn: 'Lanjutkan dengan Google',
    signingIn: 'Membuka Google…',
    signInError: 'Google tidak dapat dibuka. Coba lagi.',
    library: 'Ceritamu',
    libraryPlaceholder: 'Belum ada cerita di sini.',
    newStory: 'Cerita baru',
    comingSoon: 'Segera hadir',
    storyCapacity: '0 dari 5',
    signOut: 'Keluar',
    signingOut: 'Sedang keluar…',
    signOutError: 'Tidak dapat keluar. Coba lagi.',
  },
  en: {
    tagline: 'A writing companion for the stories you want to keep telling.',
    language: 'Language',
    languageName: 'English',
    checkingSession: 'Checking your session…',
    sessionError: 'We couldn’t check your session.',
    retry: 'Try again',
    privacy: 'Privacy',
    loginPrivacy: 'You sign in with your Google account. Your email address is shown in your library.',
    checkingGoogle: 'Checking sign-in availability…',
    googleUnavailable: 'Google sign-in is not configured.',
    configError: 'We couldn’t check whether Google sign-in is available.',
    googleSignIn: 'Continue with Google',
    signingIn: 'Opening Google…',
    signInError: 'We couldn’t open Google sign-in. Try again.',
    library: 'Your stories',
    libraryPlaceholder: 'There are no stories here yet.',
    newStory: 'New story',
    comingSoon: 'Coming soon',
    storyCapacity: '0 of 5',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
    signOutError: 'We couldn’t sign you out. Try again.',
  },
}

type Copy = (typeof copy)[Language]
type GoogleStatus = 'checking' | 'configured' | 'unconfigured' | 'error'

const buttonClass =
  'inline-flex min-h-tap min-w-tap cursor-pointer items-center justify-center rounded-md bg-ink px-5 py-2 text-sm font-semibold text-canvas enabled:hover:bg-ink-hover disabled:cursor-not-allowed'
const quietClass =
  'inline-flex min-h-tap min-w-tap cursor-pointer items-center justify-center rounded-sm text-muted hover:bg-raised hover:text-ink'
const detailClass = 'text-sm text-secondary-ink'
const headingClass = 'font-serif text-heading leading-heading tracking-heading'

function LanguageToggle({ language, onChange }: { language: Language; onChange: (option: Language) => void }) {
  return (
    <div aria-label={copy[language].language} role="group" className="flex shrink-0 gap-1">
      {languages.map((option) => (
        <button
          key={option}
          type="button"
          lang={option}
          aria-label={copy[option].languageName}
          aria-pressed={language === option}
          onClick={() => onChange(option)}
          className={`${quietClass} text-tiny font-semibold tracking-label uppercase aria-pressed:text-ink aria-pressed:underline aria-pressed:underline-offset-4`}
        >
          {option}
        </button>
      ))}
    </div>
  )
}

function Login({ text }: { text: Copy }) {
  const [google, setGoogle] = useState<GoogleStatus>('checking')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()

    async function checkGoogle() {
      try {
        const response = await fetch('/api/auth-config', { signal: controller.signal })
        if (!response.ok) throw new Error('Sign-in availability request failed')
        const { googleConfigured } = await response.json()
        if (!controller.signal.aborted) setGoogle(googleConfigured ? 'configured' : 'unconfigured')
      } catch {
        if (!controller.signal.aborted) setGoogle('error')
      }
    }

    void checkGoogle()
    return () => controller.abort()
  }, [attempt])

  async function continueWithGoogle() {
    setBusy(true)
    setFailed(false)
    try {
      const { error } = await signIn.social({ provider: 'google', callbackURL: '/' })
      if (error) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="mt-3 font-serif leading-prose text-balance text-secondary-ink">{text.tagline}</p>
      {google === 'error' ? (
        <div className="mt-6 space-y-3">
          <p role="alert" className={detailClass}>{text.configError}</p>
          <button type="button" className={`${buttonClass} w-full`} onClick={() => {
            setGoogle('checking')
            setAttempt((previous) => previous + 1)
          }}>{text.retry}</button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`${buttonClass} mt-6 w-full disabled:bg-raised disabled:text-secondary-ink`}
            disabled={google !== 'configured' || busy}
            aria-describedby={google === 'unconfigured' ? 'google-status' : undefined}
            onClick={continueWithGoogle}
          >
            {busy ? text.signingIn : text.googleSignIn}
          </button>
          {google !== 'configured' && (
            <p id="google-status" role="status" className={`mt-3 ${detailClass}`}>
              {google === 'checking' ? text.checkingGoogle : text.googleUnavailable}
            </p>
          )}
        </>
      )}
      {failed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.signInError}</p>}
    </>
  )
}

function Library({ text, user, languageSwitch }: { text: Copy; user: { email: string }; languageSwitch: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function leave() {
    setBusy(true)
    setFailed(false)
    try {
      const { error } = await signOut()
      if (error) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b border-hairline bg-surface">
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 px-5 py-3 sm:px-8">
          <p className="flex min-h-tap items-center font-serif text-2xl leading-heading tracking-heading">Inku</p>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 text-right text-sm">
            <p className="min-w-0 wrap-anywhere text-muted">{user.email}</p>
            <button type="button" className={`${quietClass} shrink-0 px-2 disabled:pointer-events-none`} onClick={leave} disabled={busy}>
              {busy ? text.signingOut : text.signOut}
            </button>
          </div>
          {failed && <p role="alert" className={`col-start-2 text-right ${detailClass}`}>{text.signOutError}</p>}
        </div>
      </header>
      <main className="grid flex-1 place-items-center px-5 py-12 text-center sm:px-8">
        <div className="w-full max-w-login">
          <h1 className={headingClass}>{text.library}</h1>
          <p className="mt-3 text-muted">{text.libraryPlaceholder}</p>
          <button type="button" className={`${buttonClass} mt-6`} aria-describedby="story-availability" disabled>
            {text.newStory}
          </button>
          <p id="story-availability" className="mt-2 text-sm text-muted">{text.comingSoon}</p>
          <p className="mt-6 text-tiny text-muted tabular-nums">{text.storyCapacity}</p>
        </div>
      </main>
      <footer className="flex justify-center px-5 py-4">
        {languageSwitch}
      </footer>
    </div>
  )
}

export default function App() {
  const [language, setLanguage] = useState<Language>(() =>
    navigator.language.startsWith('id') ? 'id' : 'en',
  )
  const { data: session, isPending, error, refetch } = useSession()
  const text = copy[language]

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const languageSwitch = <LanguageToggle language={language} onChange={setLanguage} />

  if (!isPending && !error && session) {
    return <Library text={text} user={session.user} languageSwitch={languageSwitch} />
  }

  return (
    <div className="grid min-h-svh place-items-center px-5 py-12">
      <div className="w-full max-w-login">
        <main className="text-center">
          <h1 className={headingClass}>Inku</h1>
          {isPending ? (
            <p role="status" className={`mt-3 ${detailClass}`}>{text.checkingSession}</p>
          ) : error ? (
            <>
              <p role="alert" className={`mt-3 ${detailClass}`}>{text.sessionError}</p>
              <button type="button" className={`${buttonClass} mt-6 w-full`} onClick={() => void refetch()}>
                {text.retry}
              </button>
            </>
          ) : (
            <Login text={text} />
          )}
        </main>
        <footer className="mt-8 flex items-start justify-between gap-3 border-t border-hairline pt-3">
          {languageSwitch}
          <details className="min-w-0 text-right">
            <summary className={`${quietClass} px-2 text-sm underline underline-offset-4`}>
              {text.privacy}
            </summary>
            <p className={`pb-2 ${detailClass}`}>{text.loginPrivacy}</p>
          </details>
        </footer>
      </div>
    </div>
  )
}

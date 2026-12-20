import { useEffect, useState } from 'react'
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
    loginPrivacy: 'Masuk untuk menyimpan draf secara online di akunmu. Drafmu tidak dibagikan kepada pengguna lain.',
    checkingGoogle: 'Memeriksa akses masuk…',
    googleUnavailable: 'Login dengan Google belum dikonfigurasi.',
    configError: 'Akses masuk dengan Google tidak dapat diperiksa.',
    googleSignIn: 'Lanjutkan dengan Google',
    signingIn: 'Membuka Google…',
    signInError: 'Google tidak dapat dibuka. Coba lagi.',
    library: 'Perpustakaan pribadimu',
    libraryPlaceholder: 'Koleksi ceritamu akan tersedia di sini.',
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
    loginPrivacy: 'Sign in to save drafts to your account in the cloud. They aren’t shared with other users.',
    checkingGoogle: 'Checking sign-in availability…',
    googleUnavailable: 'Google sign-in is not configured.',
    configError: 'We couldn’t check whether Google sign-in is available.',
    googleSignIn: 'Continue with Google',
    signingIn: 'Opening Google…',
    signInError: 'We couldn’t open Google sign-in. Try again.',
    library: 'Your private library',
    libraryPlaceholder: 'Your stories will appear here.',
    signOut: 'Sign out',
    signingOut: 'Signing out…',
    signOutError: 'We couldn’t sign you out. Try again.',
  },
}

type Copy = (typeof copy)[Language]
type GoogleStatus = 'checking' | 'configured' | 'unconfigured' | 'error'

const buttonClass =
  'min-h-11 cursor-pointer rounded-md bg-[#26362c] px-5 py-2 text-sm font-semibold text-[#f7f3e9] hover:bg-[#3b5044] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#26362c] disabled:cursor-not-allowed disabled:bg-[#dce4d2] disabled:text-[#4a5c50]'
const detailClass = 'text-sm leading-relaxed text-[#4a5c50]'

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
      <h1 className="font-serif text-7xl leading-none tracking-[-0.04em] sm:text-8xl">Inku</h1>
      <p className="mt-5 text-base leading-relaxed text-balance text-[#4a5c50]">{text.tagline}</p>
      <p className={`mt-6 ${detailClass}`}>{text.loginPrivacy}</p>
      {google === 'error' ? (
        <div className="mt-5 space-y-3">
          <p role="alert" className={detailClass}>{text.configError}</p>
          <button type="button" className={buttonClass} onClick={() => {
            setGoogle('checking')
            setAttempt((previous) => previous + 1)
          }}>{text.retry}</button>
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`mt-5 ${buttonClass}`}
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

function Library({ text, user }: { text: Copy; user: { name: string; email: string } }) {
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
    <>
      <h1 className="font-serif text-4xl leading-tight tracking-tight sm:text-5xl">{text.library}</h1>
      <p className="mt-4 font-semibold wrap-anywhere">{user.name}</p>
      <p className={`wrap-anywhere ${detailClass}`}>{user.email}</p>
      <p className={`mt-6 ${detailClass}`}>{text.libraryPlaceholder}</p>
      <button type="button" className={`mt-5 ${buttonClass}`} onClick={leave} disabled={busy}>
        {busy ? text.signingOut : text.signOut}
      </button>
      {failed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.signOutError}</p>}
    </>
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

  return (
    <div className="grid min-h-svh grid-rows-[1fr_auto_1fr] bg-[#f7f3e9] px-6 py-6 text-[#26362c] selection:bg-[#dce4d2] sm:px-10 sm:py-8">
      <div
        aria-label={text.language}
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
      <main className="mx-auto w-full max-w-sm py-12 text-center">
        {isPending ? (
          <p role="status" className={detailClass}>{text.checkingSession}</p>
        ) : error ? (
          <>
            <p role="alert" className={detailClass}>{text.sessionError}</p>
            <button type="button" className={`mt-4 ${buttonClass}`} onClick={() => void refetch()}>
              {text.retry}
            </button>
          </>
        ) : session ? (
          <Library text={text} user={session.user} />
        ) : (
          <Login text={text} />
        )}
      </main>
    </div>
  )
}

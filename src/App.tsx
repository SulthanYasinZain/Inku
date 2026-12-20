import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { signIn, useSession } from './auth/auth-client'
import { initialLanguage, languages, rememberLanguage, type Language } from './i18n'
import { Landing } from './Landing'
import { readStoryId, storyHref } from './library/api'
import { Workspace } from './library/Workspace'
import { buttonClass, detailClass, quietClass } from './ui'

const copy = {
  id: {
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
  },
  en: {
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
  },
}

type Copy = (typeof copy)[Language]
type GoogleStatus = 'checking' | 'configured' | 'unconfigured' | 'error'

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

function GoogleSignIn({ text, callbackURL }: { text: Copy; callbackURL: string }) {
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
      const { error } = await signIn.social({ provider: 'google', callbackURL })
      if (error) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="landing-sign-in">
      {google === 'error' ? (
        <>
          <button type="button" className={buttonClass} aria-describedby="google-status" onClick={() => {
            setGoogle('checking')
            setAttempt((previous) => previous + 1)
          }}>{text.retry}</button>
          <p id="google-status" role="alert" className={`mt-3 ${detailClass}`}>{text.configError}</p>
        </>
      ) : (
        <>
          <button
            type="button"
            className={buttonClass}
            disabled={google !== 'configured' || busy}
            aria-describedby={google !== 'configured' || failed ? 'google-status' : undefined}
            onClick={continueWithGoogle}
          >
            {busy ? text.signingIn : text.googleSignIn}
          </button>
          {google !== 'configured' && (
            <p id="google-status" role="status" className={`mt-3 ${detailClass}`}>
              {google === 'checking' ? text.checkingGoogle : text.googleUnavailable}
            </p>
          )}
          {failed && <p id="google-status" role="alert" className={`mt-3 ${detailClass}`}>{text.signInError}</p>}
        </>
      )}
    </div>
  )
}

export default function App() {
  const [language, setLanguage] = useState(initialLanguage)
  const { data: session, isPending, error, refetch } = useSession()
  const [endedSession, setEndedSession] = useState<string>()
  const [openedIdentity, setOpenedIdentity] = useState<{ userId: string; sessionId: string; storyId: string }>()
  const current = useRef(session)
  const sessionId = session?.session.id
  const text = copy[language]
  const storyId = readStoryId(window.location.pathname)
  useLayoutEffect(() => { current.current = session }, [session])
  useLayoutEffect(() => {
    if (session && openedIdentity && session.user.id !== openedIdentity.userId) setOpenedIdentity(undefined)
  }, [session, openedIdentity])

  const recheckSession = useCallback(() => { void refetch({ query: { disableCookieCache: true } }) }, [refetch])
  const onUnauthorized = useCallback(() => {
    setEndedSession(current.current?.session.id)
    recheckSession()
  }, [recheckSession])
  const onOpened = useCallback((userId: string) => {
    const data = current.current
    if (!storyId || data?.user.id !== userId) return
    setOpenedIdentity((previous) => previous?.userId === userId && previous.sessionId === data.session.id &&
      previous.storyId === storyId ? previous : { userId, sessionId: data.session.id, storyId })
  }, [storyId])

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const languageSwitch = <LanguageToggle language={language} onChange={(option) => {
    setLanguage(option)
    rememberLanguage(option)
  }} />

  const retained = storyId && openedIdentity?.storyId === storyId &&
    (!session || session.user.id === openedIdentity.userId) ? openedIdentity : undefined
  const authorized = !!session && !error && !isPending && sessionId !== endedSession
  const sameOpenSession = !!retained && session?.user.id === retained.userId && sessionId !== endedSession
  const transient = sameOpenSession && (isPending || (!!error && (!('status' in error) || error.status !== 401)))
  const access = authorized || transient ? 'active' : 'locked'
  const identity = (authorized || transient) && session
    ? { userId: session.user.id, sessionId: session.session.id }
    : retained

  if (!identity && isPending && !endedSession) {
    return <main className="grid min-h-svh place-items-center px-5"><p role="status" className={detailClass}>{text.checkingSession}</p></main>
  }

  if (identity) {
    return <Workspace
      key={storyId ? identity.userId : identity.sessionId}
      userId={identity.userId}
      sessionId={identity.sessionId}
      access={access}
      language={language}
      email={session?.user.email ?? ''}
      languageSwitch={languageSwitch}
      storyId={storyId}
      onUnauthorized={onUnauthorized}
      onOpened={onOpened}
      recheckSession={recheckSession}
      signInAction={<GoogleSignIn text={text} callbackURL={storyId ? storyHref(storyId) + window.location.search : '/'} />}
    />
  }

  return (
    <Landing
      language={language}
      languageSwitch={languageSwitch}
      signInAction={error && !endedSession ? (
        <div className="landing-sign-in">
          <button type="button" className={buttonClass} aria-describedby="session-error" onClick={() => void refetch()}>
            {text.retry}
          </button>
          <p id="session-error" role="alert" className={`mt-3 ${detailClass}`}>{text.sessionError}</p>
        </div>
      ) : <GoogleSignIn text={text} callbackURL={storyId ? storyHref(storyId) + window.location.search : '/'} />}
      privacyDisclosure={(
        <details>
          <summary className={`${quietClass} px-2 text-sm underline underline-offset-4`}>
            {text.privacy}
          </summary>
          <p className={`landing-privacy-note ${detailClass}`}>{text.loginPrivacy}</p>
        </details>
      )}
    />
  )
}

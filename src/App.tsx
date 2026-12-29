import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { signIn, useSession } from './auth/auth-client'
import { initialLanguage, languageLabels, languages, privacyTitles, rememberLanguage, type Language } from './i18n'
import { Landing } from './Landing'
import { readStoryId, storyHref } from './library/api'
import { Workspace } from './library/Workspace'
import { isPrivacyPath, Privacy } from './Privacy'
import { buttonClass, detailClass, quietClass } from './ui'

const copy = {
  id: {
    checkingSession: 'Memeriksa sesi…',
    sessionError: 'Sesi tidak dapat diperiksa.',
    retry: 'Coba lagi',
    checkingGoogle: 'Memeriksa akses masuk…',
    googleUnavailable: 'Login dengan Google belum dikonfigurasi.',
    configError: 'Akses masuk dengan Google tidak dapat diperiksa.',
    googleSignIn: 'Lanjutkan dengan Google',
    signingIn: 'Membuka Google…',
    signInError: 'Google tidak dapat dibuka. Coba lagi.',
  },
  en: {
    checkingSession: 'Checking your session…',
    sessionError: 'We couldn’t check your session.',
    retry: 'Try again',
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
    <div aria-label={languageLabels[language].group} role="group" className="flex shrink-0 gap-1">
      {languages.map((option) => (
        <button
          key={option}
          type="button"
          lang={option}
          aria-label={languageLabels[option].name}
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

function useRecoveryFocus() {
  const pending = useRef<{ source: HTMLButtonElement; url: string; cleanup: () => void } | null>(null)
  const cancel = useCallback(() => {
    pending.current?.cleanup()
    pending.current = null
  }, [])
  useLayoutEffect(() => cancel, [cancel])

  function start(source: HTMLButtonElement) {
    cancel()
    if (document.activeElement !== source) return
    // Disabling or replacing a focused button can leave focus on the body.
    // A deliberate move elsewhere cancels the handoff, even if focus later falls back to the body.
    const onMove = (event: Event) => {
      if (event.target !== source && (event.type === 'pointerdown' || event.target !== document.body)) cancel()
    }
    document.addEventListener('focusin', onMove)
    document.addEventListener('pointerdown', onMove)
    window.addEventListener('blur', cancel)
    window.addEventListener('pagehide', cancel)
    pending.current = {
      source,
      url: window.location.href,
      cleanup: () => {
        document.removeEventListener('focusin', onMove)
        document.removeEventListener('pointerdown', onMove)
        window.removeEventListener('blur', cancel)
        window.removeEventListener('pagehide', cancel)
      },
    }
  }

  const finish = useCallback((target: HTMLButtonElement | null) => {
    const recovery = pending.current
    cancel()
    if (recovery?.url === window.location.href && target?.isConnected && !target.disabled && document.hasFocus() &&
      (document.activeElement === document.body || document.activeElement === recovery.source) &&
      document.activeElement !== target) {
      target.focus()
    }
  }, [cancel])

  return { start, finish }
}

function GoogleSignIn({ text, callbackURL, finishSessionRecovery }: {
  text: Copy; callbackURL: string; finishSessionRecovery?: (target: HTMLButtonElement | null) => void
}) {
  const [google, setGoogle] = useState<GoogleStatus>('checking')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const { start, finish } = useRecoveryFocus()

  useLayoutEffect(() => {
    if (google === 'checking' || busy) return
    const target = google === 'unconfigured' ? null : button.current
    finishSessionRecovery?.(target)
    finish(target)
  }, [google, busy, finishSessionRecovery, finish])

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

  async function continueWithGoogle(source: HTMLButtonElement) {
    start(source)
    setBusy(true)
    setFailed(false)
    try {
      const { error } = await signIn.social({ provider: 'google', callbackURL })
      if (error) setFailed(true)
      else finish(null)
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
          <button ref={button} type="button" className={buttonClass} aria-describedby="google-status" onClick={(event) => {
            start(event.currentTarget)
            setGoogle('checking')
            setAttempt((previous) => previous + 1)
          }}>{text.retry}</button>
          <p id="google-status" role="alert" className={`mt-3 ${detailClass}`}>{text.configError}</p>
        </>
      ) : (
        <>
          <button
            ref={button}
            type="button"
            className={buttonClass}
            disabled={google !== 'configured' || busy}
            aria-describedby={google !== 'configured' || failed ? 'google-status' : undefined}
            onClick={(event) => void continueWithGoogle(event.currentTarget)}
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
  const [pathname, setPathname] = useState(() => window.location.pathname)
  const isPrivacy = isPrivacyPath(pathname)

  useEffect(() => {
    function routeChange() { setPathname(window.location.pathname) }
    window.addEventListener('popstate', routeChange)
    return () => window.removeEventListener('popstate', routeChange)
  }, [])

  useEffect(() => {
    document.documentElement.lang = language
    document.title = isPrivacy ? `${privacyTitles[language]} · Inku` : 'Inku'
  }, [isPrivacy, language])

  const languageSwitch = <LanguageToggle language={language} onChange={(option) => {
    setLanguage(option)
    rememberLanguage(option)
  }} />

  return isPrivacy
    ? <Privacy language={language} languageSwitch={languageSwitch} />
    : <SessionApp language={language} languageSwitch={languageSwitch} />
}

function SessionApp({ language, languageSwitch }: { language: Language; languageSwitch: ReactNode }) {
  const { data: session, isPending, error, refetch } = useSession()
  const [endedSession, setEndedSession] = useState<string>()
  const [openedIdentity, setOpenedIdentity] = useState<{ userId: string; sessionId: string; storyId: string }>()
  const current = useRef(session)
  const sessionId = session?.session.id
  const text = copy[language]
  const storyId = readStoryId(window.location.pathname)
  const retryButton = useRef<HTMLButtonElement>(null)
  const { start: startSessionRecovery, finish: finishSessionRecovery } = useRecoveryFocus()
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

  const retained = storyId && openedIdentity?.storyId === storyId &&
    (!session || session.user.id === openedIdentity.userId) ? openedIdentity : undefined
  const authorized = !!session && !error && !isPending && sessionId !== endedSession
  const sameOpenSession = !!retained && session?.user.id === retained.userId && sessionId !== endedSession
  const transient = sameOpenSession && (isPending || (!!error && (!('status' in error) || error.status !== 401)))
  const access = authorized || transient ? 'active' : 'locked'
  const identity = (authorized || transient) && session
    ? { userId: session.user.id, sessionId: session.session.id }
    : retained
  const checking = !identity && isPending && !endedSession

  useLayoutEffect(() => {
    if (identity) finishSessionRecovery(null)
    else if (!checking && error && !endedSession) finishSessionRecovery(retryButton.current)
  }, [identity, checking, error, endedSession, finishSessionRecovery])

  if (checking) {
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
          <button ref={retryButton} type="button" className={buttonClass} aria-describedby="session-error" onClick={(event) => {
            startSessionRecovery(event.currentTarget)
            void refetch()
          }}>
            {text.retry}
          </button>
          <p id="session-error" role="alert" className={`mt-3 ${detailClass}`}>{text.sessionError}</p>
        </div>
      ) : <GoogleSignIn text={text} callbackURL={storyId ? storyHref(storyId) + window.location.search : '/'}
        finishSessionRecovery={finishSessionRecovery} />}
    />
  )
}

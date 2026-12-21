import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { StoryDetail, StoryList, StoryMetadata, StorySummary } from '../../shared/contracts'
import { signOut } from '../auth/auth-client'
import { EditorDialog } from '../editor/EditorDialog'
import { discardDraft, listDrafts, type RecoveryDraft } from '../editor/recovery'
import { acquireChapterLease, announceSessionSignOut, prepareSessionEditors, type ChapterLease } from '../editor/locks'
import { RecoveryShelf } from './RecoveryShelf'
import type { Language } from '../i18n'
import { buttonClass, detailClass, headingClass, quietClass } from '../ui'
import { requestStoryApi, storiesApi, StoryApiError, storyHref, useStoryResource } from './api'
import { bookActionId, Bookshelf } from './Bookshelf'
import { libraryCopy, type LibraryCopy } from './copy'
import { StoryDialog } from './StoryDialog'

const workspaceClass = 'mx-auto w-full max-w-4xl px-5 sm:px-8'
const WritingWorkspace = lazy(() => import('../editor/WritingWorkspace'))
type LeaveMode = 'check' | 'discard' | 'anyway'

function Library({ text, language, userId, onUnauthorized }: {
  text: LibraryCopy
  language: Language
  userId: string
  onUnauthorized: () => void
}) {
  const { resource, setResource, reload } = useStoryResource<StoryList>(storiesApi(), onUnauthorized, userId)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState<'limit' | 'createError'>()
  const [actionStory, setActionStory] = useState<StorySummary>()
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<string | null | undefined>(undefined)
  const list = resource.status === 'ready' ? resource.data : undefined
  const full = !!list && list.stories.length >= list.limit
  const capacityNotice = full || (notice === 'limit' && resource.status === 'loading')
  const showNotice = capacityNotice || notice === 'createError'

  useLayoutEffect(() => {
    if (actionStory || returnFocus.current === undefined) return
    const book = returnFocus.current ? document.getElementById(bookActionId(returnFocus.current)) : null
    const target = book ?? heading.current
    target?.focus()
    returnFocus.current = undefined
  }, [actionStory])

  async function create() {
    if (!list || full || creating) return
    setCreating(true)
    setNotice(undefined)
    try {
      const { story } = await requestStoryApi<{ story: StoryDetail }>(storiesApi(), onUnauthorized, {
        method: 'POST', body: { title: text.untitled }, userId,
      })
      window.location.assign(storyHref(story.id))
    } catch (error) {
      if (error instanceof StoryApiError && error.code === 'STORY_LIMIT') {
        setNotice('limit')
        reload()
      } else {
        setNotice('createError')
      }
      setCreating(false)
    }
  }

  function closeStoryDialog(restoreAction: boolean) {
    returnFocus.current = restoreAction ? actionStory?.id ?? null : null
    setActionStory(undefined)
  }

  function updateList(story: StoryMetadata | null) {
    const previous = actionStory
    if (!previous) return
    closeStoryDialog(!!story)
    if (!story) setNotice(undefined)
    setResource((current) => {
      if (current.status !== 'ready') return current
      const stories = story
        ? current.data.stories.map((row) => row.id === story.id ? { ...row, ...story } : row)
          .sort((a, b) => b.updatedAt - a.updatedAt || a.slot - b.slot)
        : current.data.stories.filter((row) => row.id !== previous.id)
      return { status: 'ready', data: { ...current.data, stories } }
    })
  }

  return (
    <main className={`${workspaceClass} pt-10 pb-16 sm:pt-14`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div>
          <h1 id="library-heading" ref={heading} tabIndex={-1} className={headingClass}>{text.library}</h1>
          {list && <p className={`mt-2 tabular-nums ${detailClass}`}>{text.capacity(list.stories.length, list.limit)}</p>}
        </div>
        <button
          type="button"
          className={buttonClass}
          onClick={() => void create()}
          disabled={!list || full || creating}
          aria-describedby={showNotice ? 'library-notice' : undefined}
        >{creating ? text.creating : text.newStory}</button>
      </div>
      <p role="status" className="sr-only">{creating ? text.creating : ''}</p>
      {showNotice && (
        <p id="library-notice" role={notice ? 'alert' : undefined} className={`mt-3 ${detailClass}`}>
          {notice === 'createError' ? text.createError : text.atCapacity}
        </p>
      )}

      <div className="mt-8">
        {resource.status === 'loading' && <p role="status" className={`py-6 ${detailClass}`}>{text.loadLibrary}</p>}
        {resource.status === 'error' && (
          <LoadError message={text.libraryError} retry={text.retry} onRetry={() => { setNotice(undefined); reload() }} />
        )}
        {list && <>
          {list.stories.length === 0 && (
            <div className="mb-4">
              <h2 className="text-sm font-semibold">{text.emptyTitle}</h2>
              <p className={`mt-1 ${detailClass}`}>{text.emptyNote}</p>
            </div>
          )}
          <Bookshelf list={list} text={text} language={language} creating={creating}
            onCreate={() => void create()} onAction={setActionStory} />
        </>}
      </div>
      {list && <RecoveryShelf userId={userId} storyIds={new Set(list.stories.map((story) => story.id))} text={text} />}
      {actionStory && <StoryDialog
        story={actionStory}
        text={text}
        language={language}
        userId={userId}
        onUnauthorized={onUnauthorized}
        onDismiss={() => closeStoryDialog(true)}
        onSaved={updateList}
      />}
    </main>
  )
}

function LoadError({ message, retry, onRetry }: { message: string; retry: string; onRetry: () => void }) {
  return (
    <div className="py-6">
      <p role="alert" className={detailClass}>{message}</p>
      <button type="button" className={`${quietClass} mt-2 px-2 text-sm underline underline-offset-4`}
        onClick={onRetry}>{retry}</button>
    </div>
  )
}

export function Workspace({ language, email, languageSwitch, storyId, userId, sessionId, access,
  onUnauthorized, onOpened, recheckSession, signInAction }: {
  language: Language
  email: string
  languageSwitch: ReactNode
  storyId?: string
  userId: string
  sessionId: string
  access: 'active' | 'locked'
  onUnauthorized: () => void
  onOpened: (userId: string) => void
  recheckSession: () => void
  signInAction: ReactNode
}) {
  const [leaveMode, setLeaveMode] = useState<LeaveMode>()
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState<RecoveryDraft[]>()
  const [checkFailed, setCheckFailed] = useState(false)
  const [discardFailed, setDiscardFailed] = useState(false)
  const [editorsUnverified, setEditorsUnverified] = useState(false)
  const leaveAbort = useRef<AbortController>(null)
  const mounted = useRef(false)
  const signOutButton = useRef<HTMLButtonElement>(null)
  const restoreSignOutFocus = useRef(false)
  const text = libraryCopy[language]
  const leaving = leaveMode !== undefined
  const showSignOutDialog = !!pending || checkFailed

  useLayoutEffect(() => {
    if (leaving || showSignOutDialog || !restoreSignOutFocus.current) return
    restoreSignOutFocus.current = false
    if (document.activeElement === document.body) signOutButton.current?.focus()
  }, [leaving, showSignOutDialog])

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      leaveAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    // A restored browser history entry may hold stale list or account data.
    function revalidate(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', revalidate)
    return () => window.removeEventListener('pageshow', revalidate)
  }, [])

  async function leave(mode: LeaveMode = 'check') {
    if (leaving || (mode === 'anyway' && !checkFailed) || (mode === 'discard' && !pending)) return
    setLeaveMode(mode)
    setFailed(false)
    setDiscardFailed(false)
    const leases: ChapterLease[] = []
    const abort = new AbortController()
    leaveAbort.current = abort
    let peersChecked = !editorsUnverified
    try {
      if (mode === 'check') {
        peersChecked = await prepareSessionEditors(userId, sessionId, abort.signal)
        if (!mounted.current || abort.signal.aborted) return
        setEditorsUnverified(!peersChecked)
      }
      if (mode === 'discard' && pending) {
        try {
          // Guards in storage leave edits made after the confirmation was shown intact.
          for (const draft of pending) {
            if (!mounted.current) return
            const lease = await acquireChapterLease(userId, draft.chapterId, abort.signal)
            if (!lease) throw new Error('Draft is in use')
            leases.push(lease)
          }
          for (const draft of pending) {
            if (abort.signal.aborted || !await discardDraft(draft)) throw new Error('Draft changed')
          }
        } catch {
          if (mounted.current) setDiscardFailed(true)
          return
        }
      }
      if (mode !== 'anyway') {
        try {
          const drafts = await listDrafts(userId)
          if (!mounted.current) return
          // Even without BroadcastChannel, known drafts still require a deliberate decision.
          setCheckFailed(!drafts.length && !peersChecked)
          setPending(drafts.length ? drafts : undefined)
          if (drafts.length || !peersChecked) return
        } catch {
          if (mounted.current) {
            setPending(undefined)
            setCheckFailed(true)
          }
          return
        }
      }
      // "Sign out anyway" only ends the session; it never tries to delete unchecked drafts.
      if (!mounted.current) return
      const { error } = await signOut()
      if (!mounted.current) return
      if (error) setFailed(true)
      else {
        announceSessionSignOut(userId, sessionId)
        onUnauthorized()
      }
    } catch {
      if (mounted.current) setFailed(true)
    } finally {
      for (const lease of leases) lease.release()
      if (mounted.current) setLeaveMode(undefined)
    }
  }

  if (storyId) return (
    <Suspense fallback={(
      <main className={`${workspaceClass} py-6`}>
        <a href="/" className={`${quietClass} px-2 text-sm underline underline-offset-4`}>{text.back}</a>
        <p role="status" className={`mt-4 ${detailClass}`}>{text.loadOutline}</p>
      </main>
    )}>
      <WritingWorkspace key={storyId} id={storyId} language={language} languageSwitch={languageSwitch}
        userId={userId} sessionId={sessionId} access={access} onUnauthorized={onUnauthorized}
        onOpened={onOpened} recheckSession={recheckSession} signInAction={signInAction} />
    </Suspense>
  )

  return (
    <div className="min-h-svh">
      <header className="border-b border-hairline bg-surface">
        <div className={`${workspaceClass} flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3`}>
          <p className="flex min-h-tap items-center font-serif text-2xl leading-heading tracking-heading">Inku</p>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 text-sm">
            <p className="min-w-0 wrap-anywhere text-secondary-ink"><bdi>{email}</bdi></p>
            <a href="/privacy" className={`${quietClass} px-2 underline underline-offset-4`}>{text.privacy}</a>
            <button ref={signOutButton} type="button" className={`${quietClass} shrink-0 px-2`} disabled={leaving}
              onClick={() => { restoreSignOutFocus.current = true; void leave() }}>
              {leaving ? text.signingOut : text.signOut}
            </button>
            {languageSwitch}
          </div>
          {failed && !checkFailed && <p role="alert" className={`w-full sm:text-right ${detailClass}`}>{text.signOutError}</p>}
        </div>
      </header>
      <Library text={text} language={language} userId={userId} onUnauthorized={onUnauthorized} />
      {pending && (
        <EditorDialog title={text.pendingTitle} body={text.pendingBody} locked={leaving} onClose={() => setPending(undefined)}>
          <ul role="list" className="mt-3">
            {pending.map((draft) => (
              <li key={`${draft.storyId}:${draft.chapterId}`}>
                <a className={`${quietClass} max-w-full px-2 text-sm underline underline-offset-4`}
                  href={`${storyHref(draft.storyId)}?chapter=${encodeURIComponent(draft.chapterId)}`}>
                  <bdi className="wrap-anywhere">{draft.title}</bdi>
                </a>
              </li>
            ))}
          </ul>
          {discardFailed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.discardSignOutError}</p>}
          {leaveMode === 'discard' && <p role="status" className={`mt-3 ${detailClass}`}>{text.discardingDrafts}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button data-initial-focus type="button" className={`${quietClass} px-3 text-sm`} disabled={leaving}
              onClick={() => setPending(undefined)}>{text.cancel}</button>
            <button type="button" className={buttonClass} disabled={leaving}
              onClick={() => void leave('discard')}>{text.discardSignOut}</button>
          </div>
        </EditorDialog>
      )}
      {checkFailed && !pending && (
        <EditorDialog title={editorsUnverified ? text.signOutEditorsTitle : text.signOutCheckTitle}
          body={editorsUnverified ? text.signOutEditorsBody : text.signOutCheckBody} locked={leaving}
          onClose={() => setCheckFailed(false)}>
          {failed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.signOutError}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button data-initial-focus type="button" className={`${quietClass} px-3 text-sm`} disabled={leaving}
              onClick={() => setCheckFailed(false)}>{text.cancel}</button>
            <button type="button" className={buttonClass} disabled={leaving}
              onClick={() => void leave()}>{leaveMode === 'check' ? text.checkingDrafts : text.retry}</button>
            <button type="button" className={`${quietClass} px-3 text-sm`} disabled={leaving}
              onClick={() => void leave('anyway')}>{leaveMode === 'anyway' ? text.signingOut : text.signOutAnyway}</button>
          </div>
        </EditorDialog>
      )}
    </div>
  )
}

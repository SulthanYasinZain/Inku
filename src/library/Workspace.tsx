import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { StoryDetail, StoryList, StoryMetadata } from '../../shared/contracts'
import { signOut } from '../auth/auth-client'
import type { Language } from '../i18n'
import { buttonClass, detailClass, headingClass, quietClass } from '../ui'
import { requestStoryApi, storiesApi, StoryApiError, storyHref, useStoryResource } from './api'
import { libraryCopy, type LibraryCopy } from './copy'
import { StoryDialog, type StoryAction } from './StoryDialog'

const workspaceClass = 'mx-auto w-full max-w-4xl px-5 sm:px-8'

function Library({ text, language, onUnauthorized }: {
  text: LibraryCopy
  language: Language
  onUnauthorized: () => void
}) {
  const { resource, setResource, reload } = useStoryResource<StoryList>(storiesApi(), onUnauthorized)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState<'limit' | 'createError'>()
  const [action, setAction] = useState<StoryAction>()
  const heading = useRef<HTMLHeadingElement>(null)
  const list = resource.status === 'ready' ? resource.data : undefined
  const full = !!list && list.stories.length >= list.limit
  const capacityNotice = full || (notice === 'limit' && resource.status === 'loading')
  const showNotice = capacityNotice || notice === 'createError'
  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })

  async function create() {
    if (!list || full || creating) return
    setCreating(true)
    setNotice(undefined)
    try {
      const { story } = await requestStoryApi<{ story: StoryDetail }>(storiesApi(), onUnauthorized, {
        method: 'POST', title: text.untitled,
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

  function updateList(story: StoryMetadata | null) {
    const previous = action?.story
    setAction(undefined)
    if (!previous) return
    if (!story) {
      setNotice(undefined)
      heading.current?.focus()
    }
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
          <h1 ref={heading} tabIndex={-1} className={headingClass}>{text.library}</h1>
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
      {showNotice && (
        <p id="library-notice" role={notice ? 'alert' : undefined} className={`mt-3 ${detailClass}`}>
          {notice === 'createError' ? text.createError : text.atCapacity}
        </p>
      )}

      <div className="mt-8 border-t border-hairline">
        {resource.status === 'loading' && <p role="status" className={`py-6 ${detailClass}`}>{text.loadLibrary}</p>}
        {resource.status === 'error' && (
          <LoadError message={text.libraryError} retry={text.retry} onRetry={() => { setNotice(undefined); reload() }} />
        )}
        {list && (list.stories.length === 0 ? (
          <div className="pt-8">
            <h2 className="text-lg font-semibold">{text.emptyTitle}</h2>
            <p className={`mt-2 ${detailClass}`}>{text.emptyNote}</p>
          </div>
        ) : (
          <ul role="list">
            {list.stories.map((story) => (
              <li key={story.id} className="border-b border-hairline py-4 sm:flex sm:items-center sm:justify-between sm:gap-6">
                <div className="min-w-0">
                  <h2 className="wrap-anywhere font-serif text-xl leading-heading"><bdi>{story.title}</bdi></h2>
                  <p className={`mt-1.5 flex flex-wrap gap-x-3 gap-y-1 ${detailClass}`}>
                    <span>{text.lastEdited} <time dateTime={new Date(story.updatedAt).toISOString()}>{dateFormat.format(story.updatedAt)}</time></span>
                    <span>{text.chapterCount(story.chapterCount)}</span>
                  </p>
                </div>
                <div className="mt-2 flex shrink-0 flex-wrap gap-1 sm:mt-0">
                  <a href={storyHref(story.id)} className={`${quietClass} px-2 text-sm font-semibold underline underline-offset-4`}
                    aria-label={`${text.open}: ${story.title}`}>{text.open}</a>
                  <button type="button" className={`${quietClass} px-2 text-sm`}
                    aria-label={`${text.rename}: ${story.title}`}
                    onClick={() => setAction({ kind: 'rename', story })}>{text.rename}</button>
                  <button type="button" className={`${quietClass} px-2 text-sm`}
                    aria-label={`${text.delete}: ${story.title}`}
                    onClick={() => setAction({ kind: 'delete', story })}>{text.delete}</button>
                </div>
              </li>
            ))}
          </ul>
        ))}
      </div>
      {action && <StoryDialog
        action={action}
        text={text}
        onUnauthorized={onUnauthorized}
        onDismiss={() => setAction(undefined)}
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

function StoryOutline({ id, text, onUnauthorized }: {
  id: string
  text: LibraryCopy
  onUnauthorized: () => void
}) {
  const { resource, reload } = useStoryResource<{ story: StoryDetail }>(storiesApi(id), onUnauthorized)
  return (
    <main className={`${workspaceClass} pt-6 pb-16 sm:pt-10`}>
      <a href="/" className={`${quietClass} text-sm underline underline-offset-4`}>{text.back}</a>
      {resource.status === 'loading' && <h1 role="status" className={`mt-6 ${headingClass}`}>{text.loadOutline}</h1>}
      {resource.status === 'error' && (
        resource.notFound ? <h1 className={`mt-6 ${headingClass}`}>{text.notFound}</h1>
          : <LoadError message={text.outlineError} retry={text.retry} onRetry={reload} />
      )}
      {resource.status === 'ready' && (
        <>
          <h1 className={`mt-5 wrap-anywhere ${headingClass}`}><bdi>{resource.data.story.title}</bdi></h1>
          <p className={`mt-2 ${detailClass}`}>{text.editorPending}</p>
          <section aria-labelledby="outline-heading" className="mt-8 border-t border-hairline pt-6">
            <h2 id="outline-heading" className="text-sm font-semibold">{text.outline}</h2>
            <ol className="mt-2 divide-y divide-hairline" role="list">
              {resource.data.story.volumes.map((volume) => (
                <li key={volume.id} className="py-4">
                  <h3 className="wrap-anywhere font-serif text-xl"><bdi>{volume.title}</bdi></h3>
                  <ol className="mt-2 list-decimal space-y-1 pl-6 text-secondary-ink">
                    {volume.chapters.map((chapter) => <li key={chapter.id} className="wrap-anywhere"><bdi>{chapter.title}</bdi></li>)}
                  </ol>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </main>
  )
}

export function Workspace({ language, email, languageSwitch, storyId, onUnauthorized }: {
  language: Language
  email: string
  languageSwitch: ReactNode
  storyId?: string
  onUnauthorized: () => void
}) {
  const [leaving, setLeaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const text = libraryCopy[language]

  useEffect(() => {
    // A restored browser history entry may hold stale list or account data.
    function revalidate(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', revalidate)
    return () => window.removeEventListener('pageshow', revalidate)
  }, [])

  async function leave() {
    setLeaving(true)
    setFailed(false)
    try {
      const { error } = await signOut()
      if (error) setFailed(true)
      else onUnauthorized()
    } catch {
      setFailed(true)
    } finally {
      setLeaving(false)
    }
  }

  return (
    <div className="min-h-svh">
      <header className="border-b border-hairline bg-surface">
        <div className={`${workspaceClass} flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3`}>
          <p className="flex min-h-tap items-center font-serif text-2xl leading-heading tracking-heading">Inku</p>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 text-sm">
            <p className="min-w-0 wrap-anywhere text-secondary-ink"><bdi>{email}</bdi></p>
            <button type="button" className={`${quietClass} shrink-0 px-2`} onClick={() => void leave()} disabled={leaving}>
              {leaving ? text.signingOut : text.signOut}
            </button>
            {languageSwitch}
          </div>
          {failed && <p role="alert" className={`w-full sm:text-right ${detailClass}`}>{text.signOutError}</p>}
        </div>
      </header>
      {storyId
        ? <StoryOutline id={storyId} text={text} onUnauthorized={onUnauthorized} />
        : <Library text={text} language={language} onUnauthorized={onUnauthorized} />}
    </div>
  )
}

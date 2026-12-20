import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent, type ReactNode,
} from 'react'
import { useEditor } from '@tiptap/react'
import type {
  ChapterDetail, ChapterMetadata, ChapterSaved, StoryDetail, VolumeMetadata,
} from '../../shared/contracts'
import {
  CHAPTER_MAX_BYTES, CHAPTER_WARN_BYTES, DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument, type ProseDocument,
} from '../../shared/document'
import type { Language } from '../i18n'
import { requestStoryApi, storiesApi, StoryApiError, useStoryResource } from '../library/api'
import { libraryCopy, type LibraryCopy } from '../library/copy'
import { buttonClass, detailClass, headingClass, quietClass } from '../ui'
import { editorCopy, type EditorCopy } from './copy'
import { EditorDialog, RenameDialog } from './EditorDialog'
import { proseExtensions } from './prose'
import { ProseSurface, RenameIcon } from './ProseSurface'
import { listDrafts, readDraft, removeDraft, writeDraft, type RecoveryDraft } from './recovery'
import { ChapterSync, recoveryDisposition, type SyncState } from './sync'

const chapterApi = (id: string) => `/api/chapters/${encodeURIComponent(id)}`
const volumeApi = (id: string) => `/api/volumes/${encodeURIComponent(id)}`
const quietText = `${quietClass} px-2 text-sm`

function WritingBar({ title, library, languageSwitch, actions, onBack }: {
  title?: string
  library: LibraryCopy
  languageSwitch: ReactNode
  actions?: ReactNode
  onBack?: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  return (
    <header className="writing-bar">
      <div className="writing-identity">
        <a href="/" onClick={onBack} aria-label={library.back} title={library.back} className={quietClass}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none"
            stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15.5 10h-11m0 0 4.5-4.5M4.5 10 9 14.5" />
          </svg>
        </a>
        <h1 className="writing-story-title" title={title}><bdi>{title ?? 'Inku'}</bdi></h1>
      </div>
      {actions && <div className="writing-actions">{actions}</div>}
      {languageSwitch}
    </header>
  )
}

type Intent = { kind: 'library' } | { kind: 'volume' } | { kind: 'switch' | 'reload' | 'chapter'; id: string }
type Dialog = { kind: 'navigation'; intent: Intent } | { kind: 'renameChapter' } | { kind: 'renameVolume'; volume: VolumeMetadata }
type WorkIssue = 'loadError' | 'unsupported' | 'volumeError' | 'chapterError' | 'firstChapterError'
type Activity = 'saving' | 'working' | undefined
type OpenDocument = { chapter: ChapterDetail; key: number }

type AuthProps = {
  userId: string
  sessionId: string
  access: 'active' | 'paused' | 'locked'
  onUnauthorized: () => void
  onOpened: (userId: string) => void
  signInAction: ReactNode
  recheckSession: () => void
}
type RoomProps = AuthProps & { story: StoryDetail; library: LibraryCopy; text: EditorCopy; languageSwitch: ReactNode }

function ChapterEditor({ sync, text, locked, onMeasure }: {
  sync: ChapterSync
  text: EditorCopy
  locked: boolean
  onMeasure: (bytes: number) => void
}) {
  const [initial] = useState(() => sync.readContent())
  const editor = useEditor({
    extensions: proseExtensions,
    content: initial.content.length ? initial : DEFAULT_DOC,
    editable: !locked,
    onUpdate: ({ editor }) => {
      const doc = editor.state.doc
      sync.edit({ read: () => doc.toJSON() as ProseDocument })
    },
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': 'chapter-heading', spellcheck: 'true' },
    },
  })

  useLayoutEffect(() => {
    editor?.setEditable(!locked, false)
  }, [editor, locked])

  useEffect(() => {
    if (!editor) return
    let timer: number
    function measure() {
      if (!editor!.isDestroyed) onMeasure(measureBytes(JSON.stringify(editor!.getJSON())))
    }
    function schedule() {
      window.clearTimeout(timer)
      timer = window.setTimeout(measure, 300)
    }
    measure()
    editor.on('update', schedule)
    return () => {
      editor.off('update', schedule)
      window.clearTimeout(timer)
    }
  }, [editor, onMeasure])

  return editor && <ProseSurface editor={editor} text={text} locked={locked} />
}

function WritingRoom({ story, userId, access, sessionId, library, text, languageSwitch, onUnauthorized,
  onOpened, signInAction, recheckSession }: RoomProps) {
  const [volumes, setVolumes] = useState(story.volumes)
  const [open, setOpen] = useState<OpenDocument>()
  const [title, setTitle] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [activity, setActivity] = useState<Activity>(story.chapterCount ? 'working' : undefined)
  const [syncState, setSyncState] = useState<SyncState>()
  const [bytes, setBytes] = useState(0)
  const [workIssue, setWorkIssue] = useState<{ code: WorkIssue; retry?: Intent }>()
  const [dialog, setDialog] = useState<Dialog>()
  const sync = useRef<ChapterSync | null>(null)
  const lifetime = useRef<AbortController>(null)
  const auth = useRef({ access, sessionId, onUnauthorized })
  const busyRef = useRef(!!story.chapterCount)
  const leaving = useRef(false)
  const focusChapter = useRef(false)
  const chapterHeading = useRef<HTMLHeadingElement>(null)
  const active = open?.chapter
  const busy = activity !== undefined
  const dirty = syncState?.dirty ?? false
  const saveIssue = syncState?.issue

  function changeActivity(value: Activity) {
    busyRef.current = value !== undefined
    setActivity(value)
  }

  useLayoutEffect(() => {
    auth.current = { access, sessionId, onUnauthorized }
    sync.current?.setAuthorized(access === 'active')
    if (access === 'locked') {
      setDialog(undefined)
      setExpanded(false)
    }
  }, [access, sessionId, onUnauthorized])

  const request = useCallback(async <T,>(path: string, options: Parameters<typeof requestStoryApi>[2] = {}) => {
    const mount = lifetime.current
    const session = auth.current
    if (!mount || mount.signal.aborted || session.access !== 'active') throw new StoryApiError(401)
    const signal = AbortSignal.any([mount.signal, AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])])
    try {
      return await requestStoryApi<T>(path, () => {
        // The callback runs before the 401 body is read. Pause before revalidating the session.
        if (auth.current !== session || signal.aborted) return
        auth.current = { ...session, access: 'paused' }
        const current = sync.current
        current?.setAuthorized(false)
        void (current?.protect() ?? Promise.resolve()).then(() => {
          if (!mount.signal.aborted && auth.current.sessionId === session.sessionId) session.onUnauthorized()
        })
      }, { ...options, signal })
    } catch (error) {
      if (error instanceof StoryApiError && error.status === 401 && auth.current.sessionId !== session.sessionId) {
        throw new Error('Session changed during request')
      }
      throw error
    }
  }, [])

  const fetchChapter = useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      const data = await request<ChapterDetail>(chapterApi(id), { signal })
      if (signal?.aborted || lifetime.current?.signal.aborted || auth.current.access !== 'active') return
      if (data.id !== id || data.storyId !== story.id || data.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !validateDocument(data.content)) {
        setWorkIssue({ code: 'unsupported' })
        return
      }
      return data
    } catch {
      if (!signal?.aborted && !lifetime.current?.signal.aborted) setWorkIssue({ code: 'loadError', retry: { kind: 'switch', id } })
    }
  }, [request, story.id])

  const openChapter = useCallback(async (data: ChapterDetail, signal?: AbortSignal, discardCurrent = false) => {
    const mount = lifetime.current
    const key = { userId, storyId: story.id, chapterId: data.id }
    let recovered: RecoveryDraft | undefined
    let storageFailed = false
    const current = sync.current
    const replacingSameChapter = discardCurrent && current?.chapterId === data.id
    try {
      const draft = replacingSameChapter ? undefined : await readDraft(key)
      if (draft) {
        const disposition = recoveryDisposition(data, draft)
        if (disposition === 'acknowledged') await removeDraft(draft)
        else if (disposition === 'unsupported') storageFailed = true
        else recovered = draft
      }
    } catch {
      storageFailed = true
    }
    if (!mount || mount.signal.aborted || signal?.aborted || auth.current.access !== 'active' || current !== sync.current) return false
    if (discardCurrent && current && !await current.discard()) return false
    if (mount.signal.aborted || signal?.aborted || current !== sync.current) return false
    sync.current?.dispose()
    function updateOutline(saved: ChapterSaved, nextTitle: string) {
      setVolumes((volumes) => volumes.map((volume) => volume.id !== data.volumeId ? volume : {
        ...volume,
        chapters: volume.chapters.map((row) => row.id === saved.id
          ? { ...row, version: saved.version, updatedAt: saved.updatedAt, title: nextTitle }
          : row),
      }))
    }
    const next = new ChapterSync(key, data, {
      writeDraft, removeDraft,
      put: (body) => request<ChapterSaved>(chapterApi(data.id), { method: 'PUT', body }),
      get: () => request<ChapterDetail>(chapterApi(data.id)),
      onChange: setSyncState, onMeasure: setBytes, onSaved: updateOutline,
    }, { recovered, storageFailed, online: navigator.onLine })
    sync.current = next
    setOpen((previous) => ({ chapter: data, key: (previous?.key ?? 0) + 1 }))
    setTitle(next.title)
    setBytes(0)
    setWorkIssue(undefined)
    updateOutline(data, data.title)
    next.setAuthorized(auth.current.access === 'active')
    next.start()
    onOpened(userId)
    return true
  }, [onOpened, request, story.id, userId])

  useLayoutEffect(() => {
    const abort = new AbortController()
    lifetime.current = abort
    return () => {
      abort.abort()
      sync.current?.dispose()
      sync.current = null
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    async function initialLoad() {
      const chapters = story.volumes.flatMap((volume) => volume.chapters)
      const requested = new URLSearchParams(window.location.search).get('chapter')
      let id = chapters.find((chapter) => chapter.id === requested)?.id
      if (!id && chapters.length) {
        const drafts = await listDrafts(userId).catch(() => [])
        id = drafts.find((draft) => draft.storyId === story.id && chapters.some((chapter) => chapter.id === draft.chapterId))?.chapterId
      }
      if (abort.signal.aborted) return
      id ??= chapters[0]?.id
      const data = id && await fetchChapter(id, abort.signal)
      if (data) await openChapter(data, abort.signal)
    }
    void initialLoad().finally(() => {
      if (!abort.signal.aborted) changeActivity(undefined)
    })
    return () => abort.abort()
  }, [fetchChapter, openChapter, story, userId])

  useLayoutEffect(() => {
    if (open && !dialog && focusChapter.current) {
      focusChapter.current = false
      chapterHeading.current?.focus()
    }
  }, [open, dialog])

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (leaving.current || !sync.current?.state.dirty) return
      void sync.current.flushLocal()
      event.preventDefault()
      event.returnValue = ''
    }
    function protect() { void sync.current?.flushLocal() }
    function visibility() { if (document.visibilityState === 'hidden') protect() }
    function blur() { if (!busyRef.current) void sync.current?.flush() }
    function connection() { sync.current?.setOnline(navigator.onLine) }
    function keydown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (auth.current.access === 'locked') return
      event.preventDefault()
      if (!busyRef.current && !event.repeat && !event.isComposing) void sync.current?.flush()
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('pagehide', protect)
    window.addEventListener('blur', blur)
    window.addEventListener('online', connection)
    window.addEventListener('offline', connection)
    window.addEventListener('keydown', keydown)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('pagehide', protect)
      window.removeEventListener('blur', blur)
      window.removeEventListener('online', connection)
      window.removeEventListener('offline', connection)
      window.removeEventListener('keydown', keydown)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  async function appendChapter(volumeId: string) {
    const { chapter } = await request<{ chapter: ChapterMetadata }>(
      `${volumeApi(volumeId)}/chapters`, { method: 'POST', body: {} },
    )
    setVolumes((current) => current.map((volume) => volume.id !== volumeId ? volume : {
      ...volume, chapters: [...volume.chapters, chapter], chapterCount: volume.chapterCount + 1,
    }))
    return chapter.id
  }

  async function navigate(intent: Intent, mode: 'flush' | 'discard' | 'keep' = 'flush') {
    const locked = () => auth.current.access === 'locked'
    if (busyRef.current || locked()) return
    const previous = sync.current
    const needsSave = mode === 'flush' && previous?.state.dirty
    if (mode !== 'flush') previous?.hold(true)
    changeActivity(needsSave ? 'saving' : 'working')
    let retainPrompt = false
    try {
      if (needsSave && !await previous.flush()) {
        retainPrompt = true
        return
      }
      if (mode === 'keep' && previous && !await previous.protect()) {
        retainPrompt = true
        return
      }
      if (intent.kind === 'library') {
        if (mode === 'discard' && previous && !await previous.discard()) {
          retainPrompt = true
          return
        }
        leaving.current = true
        window.location.assign('/')
        return
      }
      changeActivity('working')
      setWorkIssue(undefined)
      let id: string
      if (intent.kind === 'volume') {
        let volume: VolumeMetadata
        try {
          const created = await request<{ volume: VolumeMetadata }>(
            `${storiesApi(story.id)}/volumes`, { method: 'POST', body: {} },
          )
          volume = created.volume
          setVolumes((current) => [...current, { ...volume, chapters: [], chapterCount: 0 }])
        } catch {
          setWorkIssue({ code: 'volumeError' })
          return
        }
        try {
          id = await appendChapter(volume.id)
        } catch {
          setExpanded(true)
          setWorkIssue({ code: 'firstChapterError' })
          return
        }
      } else if (intent.kind === 'chapter') {
        try {
          id = await appendChapter(intent.id)
        } catch {
          setWorkIssue({ code: 'chapterError' })
          return
        }
      } else {
        id = intent.id
      }
      const data = await fetchChapter(id)
      if (!data) return
      focusChapter.current = true
      if (await openChapter(data, undefined, mode === 'discard')) {
        setExpanded(false)
        const url = new URL(window.location.href)
        url.searchParams.set('chapter', id)
        window.history.replaceState(null, '', url)
      } else {
        focusChapter.current = false
        retainPrompt = mode === 'discard'
      }
    } finally {
      if (mode !== 'flush' && !leaving.current) previous?.hold(false)
      setDialog(retainPrompt && !locked() ? { kind: 'navigation', intent } : undefined)
      changeActivity(undefined)
    }
  }

  function requestNavigation(intent: Intent) {
    if (busyRef.current) return
    if (intent.kind === 'reload') setDialog({ kind: 'navigation', intent })
    else void navigate(intent)
  }

  function backToLibrary(event: MouseEvent<HTMLAnchorElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    requestNavigation({ kind: 'library' })
  }

  async function renameVolume(volume: VolumeMetadata, nextTitle: string) {
    if (busyRef.current) return false
    changeActivity('working')
    try {
      const { volume: updated } = await request<{ volume: VolumeMetadata }>(
        volumeApi(volume.id), { method: 'PATCH', body: { title: nextTitle } },
      )
      setVolumes((current) => current.map((row) => row.id === updated.id ? { ...row, ...updated } : row))
      setDialog(undefined)
      return true
    } catch {
      return false
    } finally {
      changeActivity(undefined)
    }
  }

  if (access === 'locked') return (
    <>
      <WritingBar library={library} languageSwitch={languageSwitch} />
      <main className="writing-empty">
        <h2 className={headingClass}>{text.sessionEnded}</h2>
        <p className={`mt-2 ${detailClass}`}>{text.session}</p>
        {dirty && !syncState?.backedUp ? (
          <>
            <p role="alert" className={`mt-2 ${detailClass}`}>{text.sessionKeepTab}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href="/" target="_blank" rel="noopener" className={buttonClass}>{text.signInTab}</a>
              <button type="button" className={quietText} onClick={recheckSession}>{library.retry}</button>
            </div>
          </>
        ) : (
          <>
            {dirty && <p role="status" className={`mt-2 ${detailClass}`}>{text.onDevice}</p>}
            {signInAction}
            <button type="button" className={quietText} onClick={recheckSession}>{library.retry}</button>
          </>
        )}
      </main>
    </>
  )

  const status = saveIssue === 'session' ? text.sessionEnded : saveIssue === 'conflict' ? text.conflictStatus
    : syncState?.saving ? text.saving : saveIssue && !(saveIssue === 'saveError' && syncState?.offline) ? text.notSaved
      : dirty ? syncState?.backedUp ? text.onDevice : text.unsaved : active ? text.saved : ''
  return (
    <>
      <WritingBar title={story.title} library={library} languageSwitch={languageSwitch} onBack={backToLibrary}
        actions={(
          <>
            <span role="status" className={`writing-status ${detailClass}`}>{status}</span>
            <button type="button" className={buttonClass} aria-keyshortcuts="Control+S Meta+S"
              disabled={!dirty || busy || !!(saveIssue && saveIssue !== 'saveError') || syncState?.offline}
              onClick={() => void sync.current?.flush()}>{text.save}</button>
          </>
        )} />
      <div className="writing-layout">
        <div className="writing-outline-toggle">
          <button type="button" className={quietText} aria-controls="story-outline" aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none"
              stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M4 5h12M4 10h9M4 15h6" />
            </svg>
            {expanded ? text.hideOutline : text.showOutline}
          </button>
        </div>
        <aside id="story-outline" className="writing-outline" data-expanded={expanded}>
          <nav aria-label={library.outline}>
            <h2 className="px-2 text-sm font-semibold">{library.outline}</h2>
            <button type="button" className={`${quietText} mt-1`} disabled={busy}
              onClick={() => requestNavigation({ kind: 'volume' })}>
              <span aria-hidden="true" className="mr-2 text-base">+</span>{text.addVolume}
            </button>
            <ol role="list">
              {volumes.map((volume) => (
                <li key={volume.id} className="writing-volume">
                  <div className="writing-volume-title">
                    <h3 className="min-w-0 wrap-anywhere font-serif text-lg"><bdi>{volume.title}</bdi></h3>
                    <button type="button" className={quietClass} aria-haspopup="dialog"
                      aria-label={`${text.renameVolume}: ${volume.title}`} title={text.renameVolume} disabled={busy}
                      onClick={() => setDialog({ kind: 'renameVolume', volume })}><RenameIcon /></button>
                  </div>
                  {volume.chapters.length ? (
                    <ol role="list">
                      {volume.chapters.map((chapter) => (
                        <li key={chapter.id}>
                          <button type="button" className="writing-chapter-link" disabled={busy}
                            aria-current={chapter.id === active?.id ? 'true' : undefined}
                            onClick={() => { if (chapter.id !== active?.id) requestNavigation({ kind: 'switch', id: chapter.id }) }}>
                            <span aria-hidden="true" className="tabular-nums text-muted">{chapter.position}</span>
                            <bdi className="min-w-0 wrap-anywhere">
                              {chapter.id === active?.id ? title : chapter.title}
                            </bdi>
                          </button>
                        </li>
                      ))}
                    </ol>
                  ) : <p className="px-2 py-1 text-tiny text-muted">{text.emptyVolume}</p>}
                  <button type="button" className={quietText} aria-label={`${text.addChapter}: ${volume.title}`} disabled={busy}
                    onClick={() => requestNavigation({ kind: 'chapter', id: volume.id })}>
                    <span aria-hidden="true" className="mr-2 text-base">+</span>{text.addChapter}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        </aside>
        <main className="writing-main">
          {syncState?.storageFailed && <p role="alert" className="writing-notice">{text.storageFailed}</p>}
          {saveIssue && (
            <div className="writing-notice">
              <p role="alert">{text[saveIssue]}</p>
              {saveIssue === 'conflict' && active && (
                <button type="button" disabled={busy} className={`${quietText} underline underline-offset-4`}
                  onClick={() => requestNavigation({ kind: 'reload', id: active.id })}>{text.reload}</button>
              )}
            </div>
          )}
          {workIssue && (
            <div className="writing-notice">
              <p role="alert">{text[workIssue.code]}</p>
              {workIssue.retry && (
                <button type="button" disabled={busy} className={`${quietText} underline underline-offset-4`}
                  onClick={() => requestNavigation(workIssue.retry!)}>{library.retry}</button>
              )}
            </div>
          )}
          {bytes >= CHAPTER_WARN_BYTES && saveIssue !== 'sizeError' && (
            <p role="status" className="writing-notice writing-size">
              {bytes > CHAPTER_MAX_BYTES ? text.sizeError : text.sizeWarning}
            </p>
          )}
          {open ? (
            <article className="writing-paper" aria-labelledby="chapter-heading" aria-busy={activity === 'working'}>
              <div className="writing-chapter-heading">
                <h2 id="chapter-heading" ref={chapterHeading} tabIndex={-1} className={`min-w-0 wrap-anywhere ${headingClass}`}>
                  <bdi>{title}</bdi>
                </h2>
                <button type="button" className={quietClass} aria-haspopup="dialog" disabled={busy}
                  aria-label={text.renameChapter} title={text.renameChapter}
                  onClick={() => setDialog({ kind: 'renameChapter' })}><RenameIcon /></button>
              </div>
              <ChapterEditor key={open.key} sync={sync.current!} text={text} locked={busy || saveIssue === 'session'} onMeasure={setBytes} />
            </article>
          ) : busy ? (
            <p role="status" className={`writing-empty ${detailClass}`}>{text.loading}</p>
          ) : !workIssue && (
            <div className="writing-empty">
              <h2 className={headingClass}>{text.noChapter}</h2>
              <p className={`mt-2 ${detailClass}`}>{text.noChapterHint}</p>
            </div>
          )}
          {open && activity === 'working' && !dialog && <p role="status" className="sr-only">{text.working}</p>}
        </main>
      </div>
      {dialog?.kind === 'navigation' && (
        <EditorDialog locked={busy} onClose={() => setDialog(undefined)}
          title={dialog.intent.kind === 'reload' ? text.reload : dirty ? text.leaveHeading : text.saved}
          body={dialog.intent.kind === 'reload' ? text.reloadBody : dirty ? text.leaveBody : undefined}>
          {syncState?.storageFailed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.storageFailed}</p>}
          {saveIssue && dialog.intent.kind !== 'reload' && <p className={`mt-3 ${detailClass}`}>{text[saveIssue]}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" className={quietText} disabled={busy} onClick={() => setDialog(undefined)}>
              {library.cancel}
            </button>
            {(dirty || dialog.intent.kind === 'reload') && (
              <button type="button" disabled={busy} className={dialog.intent.kind === 'reload' ? buttonClass : quietText}
                onClick={() => void navigate(dialog.intent, 'discard')}>
                {dialog.intent.kind === 'reload' ? text.reload : text.discard}
              </button>
            )}
            {dialog.intent.kind !== 'reload' && (
              <>
                {syncState?.backedUp && <button type="button" className={quietText} disabled={busy}
                  onClick={() => void navigate(dialog.intent, 'keep')}>{text.keepDraft}</button>}
                <button type="button" className={buttonClass}
                  disabled={busy || (dirty && (syncState?.offline || !!(saveIssue && saveIssue !== 'saveError')))}
                  onClick={() => void navigate(dialog.intent)}>
                  {busy ? (activity === 'saving' ? text.saving : text.working)
                    : !dirty ? text.continue
                      : dialog.intent.kind === 'library' ? text.saveLeave
                        : dialog.intent.kind === 'switch' ? text.saveSwitch : text.saveContinue}
                </button>
              </>
            )}
          </div>
        </EditorDialog>
      )}
      {dialog?.kind === 'renameVolume' && (
        <RenameDialog kind="volume" currentTitle={dialog.volume.title} text={text} library={library} locked={busy}
          onClose={() => setDialog(undefined)} onSubmit={(nextTitle) => renameVolume(dialog.volume, nextTitle)} />
      )}
      {dialog?.kind === 'renameChapter' && (
        <RenameDialog kind="chapter" currentTitle={title} text={text} library={library} locked={busy}
          onClose={() => setDialog(undefined)} onSubmit={async (nextTitle) => {
            if (nextTitle !== title) {
              setTitle(nextTitle)
              sync.current?.edit({ title: nextTitle })
            }
            setDialog(undefined)
            return true
          }} />
      )}
    </>
  )
}

export default function WritingWorkspace({ id, language, languageSwitch, ...auth }: AuthProps & {
  id: string
  language: Language
  languageSwitch: ReactNode
}) {
  const { resource, reload } = useStoryResource<{ story: StoryDetail }>(storiesApi(id), auth.onUnauthorized)
  const library = libraryCopy[language]
  if (resource.status === 'ready') {
    return <WritingRoom {...auth} story={resource.data.story} library={library} text={editorCopy[language]}
      languageSwitch={languageSwitch} />
  }
  return (
    <>
      <WritingBar library={library} languageSwitch={languageSwitch} />
      <main className="writing-empty">
        {resource.status === 'loading' ? <p role="status" className={detailClass}>{library.loadOutline}</p>
          : resource.notFound ? <h2 className={headingClass}>{library.notFound}</h2>
            : (
              <>
                <p role="alert" className={detailClass}>{library.outlineError}</p>
                <button type="button" className={`${quietText} mt-2 underline underline-offset-4`} onClick={reload}>
                  {library.retry}
                </button>
              </>
            )}
      </main>
    </>
  )
}

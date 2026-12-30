import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent, type ReactNode, type RefObject,
} from 'react'
import { useEditor } from '@tiptap/react'
import type {
  ChapterDetail, ChapterMetadata, ChapterRestored, ChapterSaved, StoryDetail, VolumeMetadata,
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
import { discardDraft, fallbackDraftStore, readDraft, removeDraft, writeDraft, type RecoveryDraft } from './recovery'
import { acquireChapterLease, watchSessionEditors, type ChapterLease } from './locks'
import { downloadDraft } from './downloadDraft'
import { ExportActions, exportCopy } from './ExportActions'
import type { ContinuationConfig } from './ContinuationReview'
import { ChapterSync, recoveryDisposition, type SyncState } from './sync'
import { VersionHistory, versionHistoryCopy, type VersionRestoreBlock } from './VersionHistory'

const continueApi = '/api/ai/continue'
const extractApi = '/api/ai/extract'
// Knowledge POSTs wait on a model call (or the quota behind it), so they get
// the same 30s budget as continuation instead of the routine 15s.
function isKnowledgePost(path: string, method?: string) {
  return method === 'POST' && (path === continueApi || path === extractApi
    || path.endsWith('/deck/approve') || /^\/api\/(?:chapters|volumes)\/[^/]+\/summary$/.test(path))
}
const chapterApi = (id: string) => `/api/chapters/${encodeURIComponent(id)}`
const volumeApi = (id: string) => `/api/volumes/${encodeURIComponent(id)}`
const quietText = `${quietClass} px-2 text-sm`

const deckCopy = {
  en: { title: 'Story deck', loading: 'Opening the story deck…', failed: 'Could not open the story deck.', unavailable: 'Story deck unavailable.' },
  id: { title: 'Katalog cerita', loading: 'Membuka katalog cerita…', failed: 'Katalog cerita tidak dapat dibuka.', unavailable: 'Katalog cerita tidak tersedia.' },
} as const

// Chapter tools mount lazily inside the outline so opening a chapter never
// loads them, and the workspace timeout/session guards above still govern
// every request. Entity review and the chapter and volume summary editors
// live here; extraction and AI drafting happen only from explicit consent
// clicks, never on mount.
const toolsCopy = {
  en: {
    title: 'Chapter tools', loading: 'Loading chapter tools…',
    failed: 'Could not load chapter tools.', unavailable: 'Chapter tools are unavailable while this chapter cannot be edited.',
  },
  id: {
    title: 'Alat bab', loading: 'Memuat alat bab…',
    failed: 'Alat bab tidak dapat dimuat.', unavailable: 'Alat bab tidak tersedia saat bab ini tidak dapat disunting.',
  },
} as const

function LazyChapterTools({ language, config, request, locked }: {
  language: Language
  config: ContinuationConfig
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  locked: boolean
}) {
  const [entityModule, setEntityModule] = useState<typeof import('../decks/EntityReview')>()
  const [summaryModule, setSummaryModule] = useState<typeof import('../decks/SummaryEditor')>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const text = toolsCopy[language]
  useEffect(() => {
    let current = true
    void Promise.all([import('../decks/EntityReview'), import('../decks/SummaryEditor')]).then(
      ([entity, summary]) => {
        if (current) {
          setEntityModule(entity)
          setSummaryModule(summary)
        }
      },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [attempt])
  if (entityModule && summaryModule) return (
    <>
      <entityModule.EntityReview config={config} request={request} locked={locked} />
      <summaryModule.SummaryEditor kind="chapter" config={config} request={request} locked={locked} />
      <summaryModule.SummaryEditor kind="volume" config={config} request={request} locked={locked} />
    </>
  )
  return (
    <div>
      <p className={detailClass} role={failed ? 'alert' : 'status'}>{failed ? text.failed : text.loading}</p>
      {failed && <button type="button" className={quietText} onClick={() => {
        setFailed(false)
        setAttempt((value) => value + 1)
      }}>{libraryCopy[language].retry}</button>}
    </div>
  )
}

function LazyDeck({ language, storyId, request, trigger, onClose, onAccessLost }: {
  language: Language
  storyId: string
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onAccessLost: () => void
}) {
  const [module, setModule] = useState<typeof import('../decks/DeckDialog')>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const text = deckCopy[language]
  useEffect(() => {
    let current = true
    void import('../decks/DeckDialog').then(
      (loaded) => { if (current) setModule(loaded) },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [attempt])
  if (module) return <module.DeckDialog {...{ language, storyId, request, trigger, onClose, onAccessLost }} />
  return (
    <EditorDialog title={text.title} locked={false} onClose={onClose}>
      <p className={`mt-2 ${detailClass}`} role={failed ? 'alert' : 'status'}>{failed ? text.failed : text.loading}</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={quietText} data-initial-focus onClick={onClose}>
          {language === 'id' ? 'Tutup' : 'Close'}
        </button>
        {failed && <button type="button" className={buttonClass} onClick={() => {
          setFailed(false)
          setAttempt((value) => value + 1)
        }}>{libraryCopy[language].retry}</button>}
      </div>
    </EditorDialog>
  )
}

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
type Dialog = { kind: 'navigation'; intent: Intent } | { kind: 'renameChapter' } |
  { kind: 'renameVolume'; volume: VolumeMetadata } | { kind: 'export'; sessionId: string } |
  { kind: 'history'; chapterId: string; sessionId: string }
type WorkIssue = 'loadError' | 'unsupported' | 'volumeError' | 'chapterError' | 'firstChapterError'
type Activity = 'saving' | 'working' | 'copying' | undefined
type OpenDocument = { chapter: ChapterDetail; key: number; mode: ChapterLease['mode'] | 'read-only' }

type AuthProps = {
  userId: string
  sessionId: string
  access: 'active' | 'paused' | 'locked'
  onUnauthorized: () => void
  onOpened: (userId: string) => void
  signInAction: ReactNode
  recheckSession: () => void
}
type RoomProps = AuthProps & {
  story: StoryDetail; library: LibraryCopy; text: EditorCopy; language: Language; languageSwitch: ReactNode
}

function ChapterEditor({ sync, content, text, locked, continuation, request, onMeasure }: {
  continuation?: ContinuationConfig
  request: <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>
  sync: ChapterSync | null
  content: ProseDocument
  text: EditorCopy
  locked: boolean
  onMeasure: (bytes: number) => void
}) {
  const [initial] = useState(() => sync?.readContent() ?? content)
  const editorProps = useMemo(() => ({
    attributes: {
      role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': 'chapter-heading',
      spellcheck: 'true', 'aria-readonly': String(locked),
      ...(!locked && { 'aria-placeholder': text.startWriting }),
    },
  }), [locked, text.startWriting])
  const editor = useEditor({
    extensions: proseExtensions,
    content: initial.content.length ? initial : DEFAULT_DOC,
    editable: !locked,
    onUpdate: ({ editor }) => {
      const doc = editor.state.doc
      sync?.edit({ read: () => doc.toJSON() as ProseDocument })
    },
    editorProps,
  })

  useLayoutEffect(() => {
    editor?.setOptions({ editable: !locked, editorProps })
  }, [editor, locked, editorProps])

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

  return editor && <ProseSurface continuation={continuation} request={request}
    editor={editor} text={text} locked={locked} readOnly={!sync} />
}

function WritingRoom({ story, userId, access, sessionId, library, text, language, languageSwitch, onUnauthorized,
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
  const [deckOpen, setDeckOpen] = useState<string>()
  const [deckDenied, setDeckDenied] = useState<string>()
  const [toolsExpanded, setToolsExpanded] = useState(false)
  const deckTrigger = useRef<HTMLButtonElement>(null)
  const historyTrigger = useRef<HTMLButtonElement>(null)
  const deckScope = JSON.stringify([story.id, userId, sessionId])
  const showDeck = access === 'active' && deckOpen === deckScope && deckDenied !== deckScope
  const sync = useRef<ChapterSync | null>(null)
  const editing = useRef<{ chapterId: string; lease: ChapterLease } | null>(null)
  const inMemory = useRef(new Map<string, RecoveryDraft>())
  const resumeChapter = useRef<string>(undefined)
  const retiring = useRef(Promise.resolve())
  const [copyNotice, setCopyNotice] = useState<'copyFailed' | 'copyMissing' | 'copyRetained' | 'copySaved'>()
  const [restoreNotice, setRestoreNotice] = useState<number>()
  const lifetime = useRef<AbortController>(null)
  const auth = useRef({ access, sessionId, onUnauthorized })
  const busyRef = useRef(!!story.chapterCount)
  const leaving = useRef(false)
  const focusChapter = useRef(false)
  const chapterHeading = useRef<HTMLHeadingElement>(null)
  const active = open?.chapter
  // Remounting the chapter tools per chapter/session aborts their in-flight
  // work on switch; the editor and outline themselves are never remounted.
  const toolsScope = JSON.stringify([story.id, active?.id ?? '', userId, sessionId])
  const busy = activity !== undefined
  const dirty = syncState?.dirty ?? false
  const saveIssue = syncState?.issue
  const canEdit = !!sync.current && open?.mode !== 'read-only' && saveIssue !== 'session'
  const isConflict = saveIssue === 'conflict' || saveIssue === 'missing'
  const tooLarge = saveIssue === 'sizeError' || bytes > CHAPTER_MAX_BYTES
  const restoreBlocked: VersionRestoreBlock | undefined =
    open?.mode === 'read-only' || !sync.current ? 'readonly'
      : dirty || syncState?.saving ? 'unsaved'
        : syncState?.offline ? 'offline'
          : !canEdit || saveIssue || tooLarge ? 'sync' : undefined
  const exportText = exportCopy[language]
  const appending = dialog?.kind === 'navigation' && dialog.intent.kind === 'chapter'
  const offlineAppend = appending && syncState?.offline
  const oversizedAppend = appending && tooLarge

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

  useLayoutEffect(() => {
    setDeckOpen(undefined)
    setDeckDenied(undefined)
    setToolsExpanded(false)
  }, [deckScope, access])

  const closeDeck = useCallback(() => {
    setDeckOpen(undefined)
    deckTrigger.current?.focus()
  }, [])
  const denyDeck = useCallback(() => {
    setDeckOpen(undefined)
    setDeckDenied(deckScope)
  }, [deckScope])

  const request = useCallback(async <T,>(path: string, options: Parameters<typeof requestStoryApi>[2] = {}) => {
    const mount = lifetime.current
    const session = auth.current
    if (!mount || mount.signal.aborted || session.access !== 'active') throw new StoryApiError(401)
    const timeout = isKnowledgePost(path, options.method) ? 30_000 : 15_000
    const signal = AbortSignal.any([mount.signal, AbortSignal.timeout(timeout), ...(options.signal ? [options.signal] : [])])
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
      }, { ...options, signal, userId })
    } catch (error) {
      if (error instanceof StoryApiError && error.status === 401 && auth.current.sessionId !== session.sessionId) {
        throw new Error('Session changed during request')
      }
      throw error
    }
  }, [userId])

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

  const retireChapter = useCallback((remember = false) => {
    const current = sync.current
    const held = editing.current
    if (!current && !held) return retiring.current
    const draft = remember ? current?.draft() : undefined
    sync.current = null
    editing.current = null
    // Dispose freezes the captured editor state before awaiting the local transaction.
    const released = (current?.dispose() ?? Promise.resolve(true)).then((protectedDraft) => {
      if (!protectedDraft && draft) inMemory.current.set(draft.chapterId, draft)
    }).finally(() => held?.lease.release())
    retiring.current = released
    return released
  }, [])

  const openChapter = useCallback(async (id: string, signal?: AbortSignal, discardCurrent = false, preloaded?: ChapterDetail) => {
    const mount = lifetime.current
    if (!mount || mount.signal.aborted) return false
    const acquisition = signal ? AbortSignal.any([signal, mount.signal]) : mount.signal
    const key = { userId, storyId: story.id, chapterId: id }
    const current = sync.current
    const currentLease = editing.current
    const reuse = currentLease?.chapterId === id ? currentLease.lease : undefined
    const lease = reuse ?? await acquireChapterLease(userId, id, acquisition)
    const active = () => !acquisition.aborted && auth.current.access === 'active' &&
      current === sync.current && currentLease === editing.current
    let installed = false
    try {
      if (!active()) return false
      let data: ChapterDetail | undefined
      if (preloaded) {
        if (preloaded.id !== id || preloaded.storyId !== story.id
          || preloaded.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !validateDocument(preloaded.content)) {
          setWorkIssue({ code: 'unsupported' })
          return false
        }
        data = preloaded
      } else {
        // Even a takeover must fetch a fresh authenticated server version after obtaining the lock.
        data = await fetchChapter(id, acquisition)
      }
      if (!data || !active()) return false
      let recovered: RecoveryDraft | undefined
      const parked = inMemory.current.get(id)
      let storageFailed = false
      const replacingSameChapter = discardCurrent && current?.chapterId === id
      if (lease && !replacingSameChapter) {
        try {
          const draft = parked ?? await readDraft(key)
          if (!active()) return false
          if (draft) {
            const disposition = recoveryDisposition(data, draft)
            if (disposition === 'acknowledged') await removeDraft(draft)
            else if (disposition === 'unsupported') storageFailed = true
            else recovered = draft
          }
        } catch {
          storageFailed = true
        }
      }
      if (!active()) return false
      if (discardCurrent && current && !await current.discard()) return false
      if (!active()) return false
      if (!reuse) {
        await retireChapter()
        if (acquisition.aborted || auth.current.access !== 'active') return false
      } else {
        await current?.dispose()
        if (!active()) return false
      }

      const volumeId = data.volumeId
      function updateOutline(saved: ChapterSaved, nextTitle: string) {
        setRestoreNotice(undefined)
        setVolumes((volumes) => volumes.map((volume) => volume.id !== volumeId ? volume : {
          ...volume,
          chapters: volume.chapters.map((row) => row.id === saved.id
            ? { ...row, version: saved.version, updatedAt: saved.updatedAt, title: nextTitle }
            : row),
        }))
      }
      const next = lease ? new ChapterSync(key, data, {
        ...(lease.mode === 'unsupported' ? fallbackDraftStore(recovered) : { writeDraft, removeDraft, discardDraft }),
        put: (body) => request<ChapterSaved>(chapterApi(data.id), { method: 'PUT', body }),
        get: () => request<ChapterDetail>(chapterApi(data.id)),
        onChange: setSyncState, onMeasure: setBytes, onSaved: updateOutline,
      }, { recovered, storageFailed, online: navigator.onLine, inMemory: !!parked && recovered === parked }) : null
      if (lease) inMemory.current.delete(id)
      editing.current = lease ? { chapterId: id, lease } : null
      sync.current = next
      setSyncState(undefined)
      setCopyNotice(undefined)
      setOpen((previous) => ({ chapter: data, key: (previous?.key ?? 0) + 1, mode: lease?.mode ?? 'read-only' }))
      setTitle(next?.title ?? data.title)
      setBytes(0)
      setWorkIssue(undefined)
      updateOutline(data, data.title)
      next?.start()
      onOpened(userId)
      installed = true
      return true
    } finally {
      if (lease && !reuse && !installed) lease.release()
    }
  }, [fetchChapter, onOpened, request, retireChapter, story.id, userId])

  useLayoutEffect(() => {
    const abort = new AbortController()
    lifetime.current = abort
    return () => {
      abort.abort()
      void retireChapter()
    }
  }, [retireChapter])

  useEffect(() => {
    const abort = new AbortController()
    async function initialLoad() {
      const chapters = story.volumes.flatMap((volume) => volume.chapters)
      const requested = new URLSearchParams(window.location.search).get('chapter')
      const id = chapters.find((chapter) => chapter.id === requested)?.id ?? chapters[0]?.id
      if (!id) return
      // Let Strict Mode clean up its first effect before queuing a noncancelable lock request.
      await Promise.resolve()
      if (!abort.signal.aborted) await openChapter(id, abort.signal)
    }
    void initialLoad().finally(() => {
      if (!abort.signal.aborted) changeActivity(undefined)
    })
    return () => abort.abort()
  }, [openChapter, story])

  useEffect(() => watchSessionEditors(userId, sessionId, async () => {
    const editor = sync.current
    if (!editor) return !inMemory.current.size
    await editor.flush()
    return await editor.protect() && !inMemory.current.size
  }, () => {
    if (auth.current.sessionId !== sessionId) return
    const session = auth.current
    resumeChapter.current = sync.current?.chapterId ?? resumeChapter.current
    auth.current = { ...session, access: 'paused' }
    sync.current?.setAuthorized(false)
    void retireChapter(true).finally(session.onUnauthorized)
  }), [userId, sessionId, retireChapter])

  useLayoutEffect(() => {
    if (access !== 'locked' || !sync.current) return
    resumeChapter.current = sync.current.chapterId
    void retireChapter(true)
  }, [access, retireChapter])

  useEffect(() => {
    const id = resumeChapter.current
    if (access !== 'active' || !id) return
    const abort = new AbortController()
    changeActivity('working')
    void retiring.current.then(async () => {
      if (abort.signal.aborted) return
      const restored = await openChapter(id, abort.signal)
      if (abort.signal.aborted || auth.current.access !== 'active') return
      resumeChapter.current = undefined
      if (!restored) {
        setOpen((previous) => previous && { ...previous, key: previous.key + 1, mode: 'read-only' })
        setSyncState(undefined)
      }
    }).finally(() => {
      if (!abort.signal.aborted) changeActivity(undefined)
    })
    return () => abort.abort()
  }, [access, sessionId, openChapter])

  useLayoutEffect(() => {
    if (open && !dialog && focusChapter.current) {
      focusChapter.current = false
      chapterHeading.current?.focus()
    }
  }, [open, dialog])

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (leaving.current || (!sync.current?.state.dirty && !inMemory.current.size)) return
      void sync.current?.flushLocal()
      event.preventDefault()
      event.returnValue = ''
    }
    function protect() { void sync.current?.flushLocal() }
    function pageHide(event: PageTransitionEvent) {
      lifetime.current?.abort()
      const lease = editing.current?.lease
      void retireChapter(true)
      // A cached page can freeze before IndexedDB settles. Don't retain its browser lock.
      if (event.persisted) lease?.release()
    }
    function visibility() { if (document.visibilityState === 'hidden') protect() }
    function blur() { if (!busyRef.current) void sync.current?.flush() }
    function connection() { sync.current?.setOnline(navigator.onLine) }
    function keydown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (showDeck) {
        event.preventDefault()
        return
      }
      // Ctrl/Cmd+S inside the chapter tools (their dialogs included) belongs
      // to those dialogs, never to a chapter flush behind them.
      if (event.target instanceof Element && event.target.closest('[data-chapter-tools]')) {
        event.preventDefault()
        return
      }
      if (event.defaultPrevented || auth.current.access === 'locked') return
      event.preventDefault()
      if (!busyRef.current && !event.repeat && !event.isComposing) void sync.current?.flush()
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('blur', blur)
    window.addEventListener('online', connection)
    window.addEventListener('offline', connection)
    window.addEventListener('keydown', keydown)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('blur', blur)
      window.removeEventListener('online', connection)
      window.removeEventListener('offline', connection)
      window.removeEventListener('keydown', keydown)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [retireChapter, showDeck])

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
        await retireChapter()
        leaving.current = !inMemory.current.size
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
      focusChapter.current = true
      if (await openChapter(id, undefined, mode === 'discard')) {
        setExpanded(false)
        rememberChapter(id)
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

  function rememberChapter(id: string) {
    const url = new URL(window.location.href)
    url.searchParams.set('chapter', id)
    window.history.replaceState(null, '', url)
  }

  async function saveConflictCopy() {
    const editor = sync.current
    if (!active || !editor || busyRef.current || !isConflict) return
    const volumeId = active.volumeId
    changeActivity('copying')
    setCopyNotice(undefined)
    try {
      const result = await editor.saveCopy(text.copySuffix, async (body) => {
        return (await request<{ chapter: ChapterMetadata }>(
          `${volumeApi(volumeId)}/chapters/recover`, { method: 'POST', body },
        )).chapter
      })
      if (sync.current !== editor || auth.current.access !== 'active') return
      if (!result) {
        setCopyNotice('copyFailed')
        return
      }
      const { chapter } = result
      setVolumes((current) => current.map((volume) => {
        if (volume.id !== volumeId || volume.chapters.some((row) => row.id === chapter.id)) return volume
        return { ...volume, chapters: [...volume.chapters, chapter].sort((a, b) => a.position - b.position),
          chapterCount: volume.chapterCount + 1 }
      }))
      if (!result.cleared) {
        setCopyNotice('copyRetained')
        return
      }
      focusChapter.current = true
      rememberChapter(chapter.id)
      const opened = await openChapter(chapter.id)
      if (!opened) {
        focusChapter.current = false
        await retireChapter()
        setOpen(undefined)
        setSyncState(undefined)
      } else setExpanded(false)
      setCopyNotice('copySaved')
    } catch (error) {
      setCopyNotice(error instanceof StoryApiError && error.status === 404 ? 'copyMissing' : 'copyFailed')
    } finally {
      changeActivity(undefined)
    }
  }

  function requestNavigation(intent: Intent) {
    if (busyRef.current) return
    if (intent.kind === 'reload') setDialog({ kind: 'navigation', intent })
    else void navigate(intent)
  }

  async function applyRestoredChapter(restored: ChapterRestored) {
    const editor = sync.current
    setDialog(undefined)
    if (!editor || editor.chapterId !== restored.id || editor.state.dirty || busyRef.current) {
      setWorkIssue({ code: 'loadError', retry: { kind: 'switch', id: restored.id } })
      return
    }
    changeActivity('working')
    try {
      const opened = await openChapter(restored.id, undefined, false, restored)
      if (opened) {
        setExpanded(false)
        rememberChapter(restored.id)
        setRestoreNotice(restored.restoredFrom)
      }
    } finally {
      changeActivity(undefined)
    }
  }

  function sessionIsCurrent() {
    return auth.current.access === 'active' && auth.current.sessionId === sessionId && lifetime.current?.signal.aborted === false
  }

  function downloadVisibleChapter() {
    if (!open || !sessionIsCurrent()) return
    if (open.mode === 'read-only') {
      downloadDraft(open.chapter)
    } else {
      const editor = sync.current
      if (editor?.chapterId === open.chapter.id) downloadDraft({ title: editor.title, content: editor.readContent() })
    }
  }

  async function prepareStoryExport(signal: AbortSignal) {
    if (!sessionIsCurrent() || busyRef.current) return false
    const editor = sync.current
    if (editor?.state.dirty && !await editor.flush()) return false
    return !signal.aborted && sessionIsCurrent() && editor === sync.current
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

  const engine = sync.current
  const continuation: ContinuationConfig | undefined = engine && active && canEdit && access === 'active' ? {
    sync: engine, userId, sessionId, storyId: story.id, volumeId: active.volumeId, language,
    post: (body, signal) => request(continueApi, { method: 'POST', body, signal }),
    read: (id, signal) => request(chapterApi(id), { signal, cache: 'no-store' }),
    isCurrent: () => sessionIsCurrent() && !busyRef.current && sync.current === engine && engine.chapterId === active.id,
    volumeTitle: (id) => volumes.find(volume => volume.id === id)?.title,
  } : undefined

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
              <a href="/" target="_blank" rel="noopener noreferrer" className={buttonClass}>{text.signInTab}</a>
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

  const status = activity === 'copying' ? text.savingCopy
    : open?.mode === 'read-only' ? text.readOnly : saveIssue === 'session' ? text.sessionEnded : isConflict ? text.conflictStatus
    : syncState?.saving ? text.saving : saveIssue && !(saveIssue === 'saveError' && syncState?.offline) ? text.notSaved
      : dirty ? syncState?.backedUp ? text.onDevice : text.unsaved : active ? text.saved : ''
  return (
    <>
      <WritingBar title={story.title} library={library} languageSwitch={languageSwitch} onBack={backToLibrary}
        actions={(
          <>
            <span role="status" className={`writing-status ${detailClass}`}>{status}</span>
            <button type="button" className={quietText} aria-haspopup="dialog" disabled={busy || access !== 'active'}
              onClick={() => setDialog({ kind: 'export', sessionId })}>{exportText.action}</button>
            {open?.mode !== 'read-only' && <button type="button" className={buttonClass} aria-keyshortcuts="Control+S Meta+S"
              disabled={!dirty || busy || tooLarge || !!(saveIssue && saveIssue !== 'saveError') || syncState?.offline}
              onClick={() => void sync.current?.flush()}>{text.save}</button>}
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
            {access === 'active' && (deckDenied === deckScope
              ? <p className={`px-2 py-2 ${detailClass}`} role="status">{deckCopy[language].unavailable}</p>
              : <div>
                <button ref={deckTrigger} type="button" className={quietText} aria-haspopup="dialog"
                  onClick={(event) => {
                    event.currentTarget.focus()
                    setDeckOpen(deckScope)
                  }}>
                  <svg aria-hidden="true" className="mr-2 shrink-0" width="16" height="16" viewBox="0 0 20 20"
                    fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.5" y="5.5" width="13" height="10" rx="1.5" />
                    <path d="M6 3h8M7 9h6m-6 3h4" />
                  </svg>
                  {deckCopy[language].title}
                </button>
              </div>)}
            {access === 'active' && (
              <div>
                <button type="button" className={quietText} aria-expanded={toolsExpanded} aria-controls="chapter-tools"
                  onClick={() => setToolsExpanded((value) => !value)}>
                  <svg aria-hidden="true" className="mr-2 shrink-0" width="16" height="16" viewBox="0 0 20 20"
                    fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11.5 3.5 13 7.2l3.7 1.5-3.7 1.5L11.5 14l-1.5-3.8L6.3 8.7 10 7.2l1.5-3.7ZM4 15.5h12" />
                  </svg>
                  {toolsCopy[language].title}
                </button>
                {toolsExpanded && (
                  <div id="chapter-tools" data-chapter-tools className="px-2 py-1">
                    {continuation ? <LazyChapterTools key={toolsScope} language={language} config={continuation}
                      request={request} locked={busy || !canEdit} />
                      : <p className={detailClass} role="status">{toolsCopy[language].unavailable}</p>}
                  </div>
                )}
              </div>
            )}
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
                              {chapter.id === active?.id && open?.mode !== 'read-only' ? title : chapter.title}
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
          {open?.mode === 'read-only' && (
            <div className="writing-notice writing-size">
              <p role="status">{text.lockedElsewhere}</p>
              {inMemory.current.has(open.chapter.id) && <p role="status" className="mt-2">{text.lockedMemory}</p>}
              <button type="button" disabled={busy} className={`${quietText} underline underline-offset-4`}
                onClick={() => requestNavigation({ kind: 'switch', id: open.chapter.id })}>{text.retryEditing}</button>
            </div>
          )}
          {open?.mode === 'unsupported' && <p className="writing-notice writing-size">{text.locksUnavailable}</p>}
          {syncState?.storageFailed && <p role="alert" className="writing-notice">{text.storageFailed}</p>}
          {copyNotice && <p role={copyNotice === 'copyFailed' || copyNotice === 'copyMissing' ? 'alert' : 'status'} className="writing-notice writing-size">
            {text[copyNotice]}
          </p>}
          {restoreNotice !== undefined && (
            <p role="status" className="writing-notice writing-size">{versionHistoryCopy[language].restored(restoreNotice)}</p>
          )}
          {saveIssue && saveIssue !== 'sizeError' && (
            <div className="writing-notice">
              <p role="alert">{text[saveIssue]}</p>
              {isConflict && syncState?.offline && <p className="mt-2 text-secondary-ink">{text.copyOffline}</p>}
              {isConflict && active && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-ink">
                  <button type="button" className={buttonClass} disabled={busy || syncState?.offline || bytes > CHAPTER_MAX_BYTES}
                    onClick={() => void saveConflictCopy()}>{activity === 'copying' ? text.savingCopy : text.saveCopy}</button>
                  <button type="button" className={quietText} onClick={() => {
                    const draft = sync.current?.draft()
                    if (draft) downloadDraft(draft)
                  }}>{text.downloadCopy}</button>
                  {saveIssue === 'conflict' && <button type="button" disabled={busy} className={quietText}
                    onClick={() => requestNavigation({ kind: 'reload', id: active.id })}>{text.reload}</button>}
                  {saveIssue === 'missing' && <button type="button" disabled={busy} className={quietText}
                    onClick={() => setDialog({ kind: 'navigation', intent: { kind: 'library' } })}>{text.discard}</button>}
                </div>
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
          {(bytes >= CHAPTER_WARN_BYTES || tooLarge) && active && open.mode !== 'read-only' && (
            <div className={`writing-notice${tooLarge ? '' : ' writing-size'}`}>
              <p role={tooLarge ? 'alert' : 'status'}>{tooLarge ? text.sizeError : text.sizeWarning}</p>
              {syncState?.offline && <p className="mt-2 text-secondary-ink">{text.continueOffline}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-ink">
                <button type="button" className={quietText} disabled={busy || !canEdit || (syncState?.offline && !dirty)}
                  onClick={() => requestNavigation({ kind: 'chapter', id: active.volumeId })}>{text.continueChapter}</button>
                {tooLarge && <button type="button" className={`${quietText} underline underline-offset-4`}
                  onClick={downloadVisibleChapter}>{exportText.chapter}</button>}
              </div>
            </div>
          )}
          {open ? (
            <article className="writing-paper" aria-labelledby="chapter-heading" aria-busy={activity === 'working' || activity === 'copying'}>
              <div className="writing-chapter-heading">
                <h2 id="chapter-heading" ref={chapterHeading} tabIndex={-1} className={`min-w-0 wrap-anywhere ${headingClass}`}>
                  <bdi>{open.mode === 'read-only' ? open.chapter.title : title}</bdi>
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                  <button ref={historyTrigger} type="button" className={`${quietClass} px-2 text-sm`} aria-haspopup="dialog"
                    disabled={busy || access !== 'active' || saveIssue === 'session'}
                    title={versionHistoryCopy[language].title}
                    onClick={() => setDialog({ kind: 'history', chapterId: open.chapter.id, sessionId })}>
                    {versionHistoryCopy[language].action}
                  </button>
                  {open.mode !== 'read-only' && <button type="button" className={quietClass} aria-haspopup="dialog" disabled={busy || !canEdit}
                    aria-label={text.renameChapter} title={text.renameChapter}
                    onClick={() => setDialog({ kind: 'renameChapter' })}><RenameIcon /></button>}
                </div>
              </div>
              <ChapterEditor continuation={continuation} request={request} key={open.key} sync={sync.current} content={open.chapter.content} text={text}
                locked={busy || !canEdit} onMeasure={setBytes} />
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
          title={dialog.intent.kind === 'reload' ? text.reloadPrompt : dirty ? text.leaveHeading : text.saved}
          body={dialog.intent.kind === 'reload' ? text.reloadBody : offlineAppend ? text.continueOffline
            : dirty ? oversizedAppend ? text.continueDraft : text.leaveBody : undefined}>
          {syncState?.storageFailed && <p role="alert" className={`mt-3 ${detailClass}`}>{text.storageFailed}</p>}
          {saveIssue && dialog.intent.kind !== 'reload' && !offlineAppend && (
            <p className={`mt-3 ${detailClass}`}>{text[saveIssue]}</p>
          )}
          {appending && dirty && active && (
            <button type="button" className={`${quietText} mt-3 underline underline-offset-4`}
              onClick={downloadVisibleChapter}>{exportText.chapter}</button>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button data-initial-focus type="button" className={quietText} disabled={busy} onClick={() => setDialog(undefined)}>
              {library.cancel}
            </button>
            {!offlineAppend && (dirty || dialog.intent.kind === 'reload') && (
              <button type="button" disabled={busy} className={dialog.intent.kind === 'reload' ? buttonClass : quietText}
                onClick={() => void navigate(dialog.intent, 'discard')}>
                {dialog.intent.kind === 'reload' ? text.reload : text.discard}
              </button>
            )}
            {dialog.intent.kind !== 'reload' && !offlineAppend && (
              <>
                {syncState?.backedUp && <button type="button" className={oversizedAppend ? buttonClass : quietText} disabled={busy}
                  onClick={() => void navigate(dialog.intent, 'keep')}>{text.keepDraft}</button>}
                {!oversizedAppend && <button type="button" className={buttonClass}
                  disabled={busy || (dirty && (tooLarge || syncState?.offline || !!(saveIssue && saveIssue !== 'saveError')))}
                  onClick={() => void navigate(dialog.intent)}>
                  {busy ? (activity === 'saving' ? text.saving : text.working)
                    : !dirty ? text.continue
                      : dialog.intent.kind === 'library' ? text.saveLeave
                        : dialog.intent.kind === 'switch' ? text.saveSwitch : text.saveContinue}
                </button>}
              </>
            )}
          </div>
        </EditorDialog>
      )}
      {dialog?.kind === 'export' && dialog.sessionId === sessionId && access === 'active' && (
        <EditorDialog title={exportText.heading} body={exportText.savedNote} locked={false} onClose={() => setDialog(undefined)}>
          <ExportActions storyId={story.id} text={exportText} cancelText={library.cancel}
            onClose={() => setDialog(undefined)} prepare={prepareStoryExport} isCurrent={sessionIsCurrent}
            read={(path, signal) => request(path, { signal })}
            downloadChapter={open ? downloadVisibleChapter : undefined} savedChapter={open?.mode === 'read-only'} />
        </EditorDialog>
      )}
      {dialog?.kind === 'history' && dialog.sessionId === sessionId && access === 'active' && (
        <VersionHistory key={`${dialog.chapterId}:${sessionId}`} language={language} chapterId={dialog.chapterId}
          trigger={historyTrigger} request={request} restoreBlocked={restoreBlocked}
          onRestored={(restored) => void applyRestoredChapter(restored)} onClose={() => setDialog(undefined)} />
      )}
      {showDeck && <LazyDeck key={deckScope} language={language} storyId={story.id} request={request}
        trigger={deckTrigger} onClose={closeDeck} onAccessLost={denyDeck} />}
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
  const { resource, reload } = useStoryResource<{ story: StoryDetail }>(storiesApi(id), auth.onUnauthorized, auth.userId)
  const library = libraryCopy[language]
  if (resource.status === 'ready') {
    return <WritingRoom {...auth} story={resource.data.story} library={library} text={editorCopy[language]} language={language}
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

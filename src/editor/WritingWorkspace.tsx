import {
  useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState,
  type MouseEvent, type ReactNode, type RefObject,
} from 'react'
import { useEditor, type Editor } from '@tiptap/react'
import type {
  ChapterDetail, ChapterMetadata, ChapterSaved, ChapterWrite, StoryDetail, VolumeMetadata,
} from '../../shared/contracts'
import {
  CHAPTER_MAX_BYTES, CHAPTER_WARN_BYTES, DEFAULT_DOC, DOCUMENT_SCHEMA_VERSION, measureBytes, validateDocument,
} from '../../shared/document'
import type { Language } from '../i18n'
import { requestStoryApi, storiesApi, StoryApiError, useStoryResource } from '../library/api'
import { libraryCopy, type LibraryCopy } from '../library/copy'
import { buttonClass, detailClass, headingClass, quietClass } from '../ui'
import { editorCopy, type EditorCopy } from './copy'
import { EditorDialog, RenameDialog } from './EditorDialog'
import { proseExtensions } from './prose'
import { ProseSurface, RenameIcon } from './ProseSurface'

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
type SaveIssue = 'saveError' | 'sizeError' | 'invalidDocument' | 'missing' | 'conflict'
type WorkIssue = 'loadError' | 'unsupported' | 'volumeError' | 'chapterError' | 'firstChapterError'
type Activity = 'saving' | 'working' | undefined
type OpenDocument = { chapter: ChapterDetail; key: number }

function ChapterEditor({ chapter, controller, text, locked, onEdit, onMeasure }: {
  chapter: ChapterDetail
  controller: RefObject<Editor | null>
  text: EditorCopy
  locked: boolean
  onEdit: () => void
  onMeasure: (bytes: number) => void
}) {
  const editor = useEditor({
    extensions: proseExtensions,
    content: chapter.content.content.length ? chapter.content : DEFAULT_DOC,
    editable: !locked,
    onUpdate: onEdit,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': 'chapter-heading', spellcheck: 'true' },
    },
  })

  useLayoutEffect(() => {
    controller.current = editor
    return () => { controller.current = null }
  }, [controller, editor])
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

function WritingRoom({ story, library, text, languageSwitch, onUnauthorized }: {
  story: StoryDetail
  library: LibraryCopy
  text: EditorCopy
  languageSwitch: ReactNode
  onUnauthorized: () => void
}) {
  const [volumes, setVolumes] = useState(story.volumes)
  const [open, setOpen] = useState<OpenDocument>()
  const [title, setTitle] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [activity, setActivity] = useState<Activity>(story.chapterCount ? 'working' : undefined)
  const [dirty, setDirty] = useState(false)
  const [bytes, setBytes] = useState(0)
  const [saveIssue, setSaveIssue] = useState<SaveIssue>()
  const [workIssue, setWorkIssue] = useState<{ code: WorkIssue; retry?: Intent }>()
  const [dialog, setDialog] = useState<Dialog>()
  const controller = useRef<Editor | null>(null)
  const activityRef = useRef<Activity>(activity)
  const editSeq = useRef(0)
  const baseVersion = useRef(0)
  const leaving = useRef(false)
  const focusChapter = useRef(false)
  const chapterHeading = useRef<HTMLHeadingElement>(null)
  const initialChapter = useRef(story.volumes.find((volume) => volume.chapters.length)?.chapters[0].id)
  const active = open?.chapter
  const busy = activity !== undefined

  function changeActivity(value: Activity) {
    activityRef.current = value
    setActivity(value)
  }

  const loadChapter = useCallback(async (id: string, signal?: AbortSignal) => {
    try {
      const data = await requestStoryApi<ChapterDetail>(chapterApi(id), onUnauthorized, { signal })
      if (signal?.aborted) return false
      if (data.storyId !== story.id || data.schemaVersion !== DOCUMENT_SCHEMA_VERSION || !validateDocument(data.content)) {
        setWorkIssue({ code: 'unsupported' })
        return false
      }
      baseVersion.current = data.version
      setOpen((previous) => ({ chapter: data, key: (previous?.key ?? 0) + 1 }))
      setTitle(data.title)
      setBytes(0)
      setDirty(false)
      setSaveIssue(undefined)
      setWorkIssue(undefined)
      setVolumes((current) => current.map((volume) => volume.id !== data.volumeId ? volume : {
        ...volume,
        chapters: volume.chapters.map((row) => row.id === data.id
          ? { ...row, title: data.title, version: data.version, updatedAt: data.updatedAt, schemaVersion: data.schemaVersion }
          : row),
      }))
      return true
    } catch {
      if (!signal?.aborted) setWorkIssue({ code: 'loadError', retry: { kind: 'switch', id } })
      return false
    }
  }, [onUnauthorized, story.id])

  useEffect(() => {
    const id = initialChapter.current
    if (!id) return
    const abort = new AbortController()
    void loadChapter(id, abort.signal).finally(() => {
      if (!abort.signal.aborted) {
        activityRef.current = undefined
        setActivity(undefined)
      }
    })
    return () => abort.abort()
  }, [loadChapter])

  useLayoutEffect(() => {
    if (open && !dialog && focusChapter.current) {
      focusChapter.current = false
      chapterHeading.current?.focus()
    }
  }, [open, dialog])

  useEffect(() => {
    if (!dirty) return
    function warn(event: BeforeUnloadEvent) {
      if (leaving.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function markEdited() {
    editSeq.current++
    setDirty(true)
  }

  async function writeChapter() {
    const editor = controller.current
    if (!active || !editor || saveIssue === 'conflict') return false
    const seq = editSeq.current
    const content = editor.getJSON()
    const size = measureBytes(JSON.stringify(content))
    setBytes(size)
    if (size > CHAPTER_MAX_BYTES || !validateDocument(content)) {
      setSaveIssue(size > CHAPTER_MAX_BYTES ? 'sizeError' : 'invalidDocument')
      return false
    }

    setSaveIssue(undefined)
    const body: ChapterWrite = { version: baseVersion.current, schemaVersion: active.schemaVersion, title, content }
    try {
      const saved = await requestStoryApi<ChapterSaved>(chapterApi(active.id), onUnauthorized, { method: 'PUT', body })
      baseVersion.current = saved.version
      setVolumes((current) => current.map((volume) => volume.id !== active.volumeId ? volume : {
        ...volume,
        chapters: volume.chapters.map((row) => row.id === saved.id ? { ...row, ...saved, title } : row),
      }))
      if (seq === editSeq.current) setDirty(false)
      return true
    } catch (error) {
      const code = error instanceof StoryApiError ? error.code : undefined
      setSaveIssue(code === 'VERSION_CONFLICT' ? 'conflict'
        : code === 'CHAPTER_TOO_LARGE' || code === 'TOO_LARGE' ? 'sizeError'
          : code === 'VALIDATION' ? 'invalidDocument' : code === 'NOT_FOUND' ? 'missing' : 'saveError')
      return false
    }
  }

  async function save() {
    if (!dirty || activityRef.current || dialog || saveIssue === 'conflict') return
    changeActivity('saving')
    try {
      await writeChapter()
    } finally {
      changeActivity(undefined)
    }
  }

  const saveShortcut = useEffectEvent(() => { void save() })
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      event.preventDefault()
      if (!event.repeat && !event.isComposing) saveShortcut()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])

  async function appendChapter(volumeId: string) {
    const { chapter } = await requestStoryApi<{ chapter: ChapterMetadata }>(
      `${volumeApi(volumeId)}/chapters`, onUnauthorized, { method: 'POST', body: {} },
    )
    setVolumes((current) => current.map((volume) => volume.id !== volumeId ? volume : {
      ...volume, chapters: [...volume.chapters, chapter], chapterCount: volume.chapterCount + 1,
    }))
    return chapter.id
  }

  async function navigate(intent: Intent, saveFirst = false) {
    if (activityRef.current) return
    changeActivity(saveFirst ? 'saving' : 'working')
    try {
      if (saveFirst && !await writeChapter()) return
      if (intent.kind === 'library') {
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
          const created = await requestStoryApi<{ volume: VolumeMetadata }>(
            `${storiesApi(story.id)}/volumes`, onUnauthorized, { method: 'POST', body: {} },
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
      if (await loadChapter(id)) setExpanded(false)
      else focusChapter.current = false
    } finally {
      if (!saveFirst || activityRef.current !== 'saving' || leaving.current) setDialog(undefined)
      changeActivity(undefined)
    }
  }

  function requestNavigation(intent: Intent) {
    if (activityRef.current) return
    if (dirty || intent.kind === 'reload') setDialog({ kind: 'navigation', intent })
    else void navigate(intent)
  }

  function backToLibrary(event: MouseEvent<HTMLAnchorElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (!dirty && !activityRef.current) return
    event.preventDefault()
    requestNavigation({ kind: 'library' })
  }

  async function renameVolume(volume: VolumeMetadata, nextTitle: string) {
    if (activityRef.current) return false
    changeActivity('working')
    try {
      const { volume: updated } = await requestStoryApi<{ volume: VolumeMetadata }>(
        volumeApi(volume.id), onUnauthorized, { method: 'PATCH', body: { title: nextTitle } },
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

  const status = activity === 'saving' ? text.saving : saveIssue ? text.notSaved : dirty ? text.unsaved
    : active ? text.saved : ''

  return (
    <>
      <WritingBar title={story.title} library={library} languageSwitch={languageSwitch} onBack={backToLibrary}
        actions={(
          <>
            <span role="status" className={`writing-status ${detailClass}`}>{status}</span>
            <button type="button" className={buttonClass} aria-keyshortcuts="Control+S Meta+S"
              disabled={!dirty || busy || saveIssue === 'conflict'} onClick={() => void save()}>{text.save}</button>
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
              <ChapterEditor key={open.key} chapter={open.chapter} controller={controller} text={text}
                locked={activity === 'working'} onEdit={markEdited} onMeasure={setBytes} />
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
          title={dialog.intent.kind === 'reload' ? text.reload : text.leaveHeading}
          body={dialog.intent.kind === 'reload' ? text.reloadBody : text.leaveBody}>
          {saveIssue && dialog.intent.kind !== 'reload' && <p role="alert" className={`mt-3 ${detailClass}`}>{text[saveIssue]}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" className={quietText} disabled={busy} onClick={() => setDialog(undefined)}>
              {library.cancel}
            </button>
            <button type="button" disabled={busy} className={dialog.intent.kind === 'reload' ? buttonClass : quietText}
              onClick={() => void navigate(dialog.intent)}>
              {dialog.intent.kind === 'reload' ? text.reload : text.discard}
            </button>
            {dialog.intent.kind !== 'reload' && (
              <button type="button" className={buttonClass} disabled={busy || saveIssue === 'conflict'}
                onClick={() => void navigate(dialog.intent, true)}>
                {busy ? (activity === 'saving' ? text.saving : text.working)
                  : dialog.intent.kind === 'library' ? text.saveLeave
                    : dialog.intent.kind === 'switch' ? text.saveSwitch : text.saveContinue}
              </button>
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
              markEdited()
            }
            setDialog(undefined)
            return true
          }} />
      )}
    </>
  )
}

export default function WritingWorkspace({ id, language, languageSwitch, onUnauthorized }: {
  id: string
  language: Language
  languageSwitch: ReactNode
  onUnauthorized: () => void
}) {
  const { resource, reload } = useStoryResource<{ story: StoryDetail }>(storiesApi(id), onUnauthorized)
  const library = libraryCopy[language]
  if (resource.status === 'ready') {
    return <WritingRoom story={resource.data.story} library={library} text={editorCopy[language]}
      languageSwitch={languageSwitch} onUnauthorized={onUnauthorized} />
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

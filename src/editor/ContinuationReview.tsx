import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import type { ContinueRequest, ContinueResult } from '../../shared/contracts'
import { measureBytes } from '../../shared/document'
import { buttonClass, quietClass } from '../ui'
import {
  continuationBlock, ContinuationError, continuationIssue, readPassage,
  requestContinuation, requireEdition, verifyBeforeInsertion, type ContinueIssue,
} from './continuation'
import { continuationCopy } from './continuationCopy'
import { buildInsertion, captureAnchor, type ContinuationAnchor } from './continuationText'
import type { ChapterSync } from './sync'

export type ContinuationConfig = {
  sync: ChapterSync
  userId: string
  sessionId: string
  storyId: string
  volumeId: string
  language: ContinueRequest['language']
  post: (body: ContinueRequest, signal: AbortSignal) => Promise<unknown>
  read: (id: string, signal: AbortSignal) => Promise<unknown>
  isCurrent: () => boolean
  volumeTitle: (id: string) => string | undefined
}

type Target = { anchor: ContinuationAnchor; editSeq: number; version?: number }
type Proposal = {
  body: ContinueRequest
  result: ContinueResult & { prose: string }
  prose: string
  editing?: boolean
  passage?: Awaited<ReturnType<typeof readPassage>>
  insertIssue?: 'tooLarge' | 'invalid'
}
type View = { kind: 'disclose' | 'working' } | { kind: 'error'; issue: ContinueIssue } |
  { kind: 'empty'; partial: boolean } | { kind: 'proposal'; proposal: Proposal }
type Work = 'generate' | 'passage' | 'accept'

const quiet = `${quietClass} px-2 text-sm`
const action = `${buttonClass} px-3`

export function useContinuation(editor: Editor, config: ContinuationConfig | undefined, locked: boolean) {
  const [view, setView] = useState<View>()
  const [work, setWork] = useState<Work>()
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const edit = useRef<HTMLTextAreaElement>(null)
  const target = useRef<Target>(undefined)
  const task = useRef<AbortController>(undefined)
  const panelId = useId()
  const { sync, userId, sessionId, storyId, volumeId, language } = config ?? {}

  function abort() {
    task.current?.abort()
    task.current = undefined
  }

  function dismiss() {
    if (panel.current?.contains(document.activeElement)) button.current?.focus()
    abort()
    target.current = undefined
    setWork(undefined)
    setView(undefined)
  }

  useLayoutEffect(() => {
    setWork(undefined)
    setView(undefined)
    return () => {
      task.current?.abort()
      task.current = undefined
      target.current = undefined
    }
  }, [sync, userId, sessionId, storyId, volumeId, language, locked])

  useLayoutEffect(() => sync?.watchContinuation(() => {
    const captured = target.current
    if (!captured) return
    const snapshot = sync.continuationSnapshot
    const blocked = continuationBlock(sync)
    const issue = snapshot.editSeq !== captured.editSeq ||
      (captured.version !== undefined && captured.version !== snapshot.version) ? 'stale' : blocked
    // Save failures from our own flush are reported by the operation. Session,
    // lock or online changes must cancel even when the fetch is unresolved.
    if (issue && issue !== 'sync' && issue !== 'size') {
      if (panel.current?.contains(document.activeElement)) heading.current?.focus()
      abort()
      target.current = undefined
      setWork(undefined)
      setView({ kind: 'error', issue })
    }
  }), [sync])

  const expanded = !!view
  useLayoutEffect(() => { if (expanded) heading.current?.focus() }, [expanded])

  const editing = view?.kind === 'proposal' && !!view.proposal.editing
  useLayoutEffect(() => { if (editing) edit.current?.focus() }, [editing])

  if (!config || !language || !sync) return {}
  const text = continuationCopy[language]
  const settings = config
  const syncEngine = sync

  function freshTarget(): Target | undefined {
    const anchor = captureAnchor(editor.state)
    return anchor ? { anchor, editSeq: syncEngine.continuationSnapshot.editSeq } : undefined
  }

  function current() {
    if (locked || editor.isDestroyed || !editor.isEditable || !settings.isCurrent()) throw new ContinuationError('stale')
  }

  function error(issue: ContinueIssue) {
    if (panel.current?.contains(document.activeElement)) heading.current?.focus()
    target.current = undefined
    setView({ kind: 'error', issue })
  }

  function disclose() {
    heading.current?.focus()
    const blocked = continuationBlock(syncEngine)
    if (blocked) return error(blocked)
    target.current = freshTarget()
    setView(target.current ? { kind: 'disclose' } : { kind: 'error', issue: 'caret' })
  }

  async function run(kind: Work, job: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    setWork(kind)
    try {
      current()
      await job(controller.signal)
    } catch (cause) {
      if (!controller.signal.aborted) error(continuationIssue(cause))
    } finally {
      if (task.current === controller) {
        task.current = undefined
        setWork(undefined)
      }
    }
  }

  function generate() {
    if (task.current) return
    const captured = target.current
    if (!captured) return error('stale')
    heading.current?.focus()
    void run('generate', async (signal) => {
      setView({ kind: 'working' })
      const { body, result } = await requestContinuation({
        sync: syncEngine, editSeq: captured.editSeq, signal, current,
        anchor: { storyId: settings.storyId, volumeId: settings.volumeId, chapterId: syncEngine.chapterId,
          cursor: captured.anchor.cursor, language: settings.language },
        measure: () => measureBytes(JSON.stringify(editor.getJSON())),
        post: settings.post,
      })
      captured.version = result.version
      if (result.citation) {
        // Do not present even a server-supplied quotation until its exact
        // span has been verified against a fresh authenticated chapter read.
        await readPassage(settings.read, body, result.citation, signal)
      }
      signal.throwIfAborted()
      current()
      requireEdition(syncEngine, captured.editSeq, captured.version)
      setView(result.prose === null ? { kind: 'empty', partial: result.partialContext }
        : { kind: 'proposal', proposal: { body, result: { ...result, prose: result.prose }, prose: result.prose } })
    })
  }

  function update(proposal: Proposal) { setView({ kind: 'proposal', proposal }) }

  function inspect(proposal: Proposal) {
    if (task.current) return
    if (proposal.passage) return update({ ...proposal, passage: undefined })
    const captured = target.current
    const citation = proposal.result.citation
    if (!captured || !citation) return error('stale')
    void run('passage', async (signal) => {
      requireEdition(syncEngine, captured.editSeq, proposal.body.chapterVersion)
      const passage = await readPassage(settings.read, proposal.body, citation, signal)
      signal.throwIfAborted()
      current()
      requireEdition(syncEngine, captured.editSeq, proposal.body.chapterVersion)
      update({ ...proposal, passage })
    })
  }

  function accept(proposal: Proposal) {
    if (task.current || !proposal.prose.trim()) return
    const captured = target.current
    if (!captured) return error('stale')
    void run('accept', async (signal) => {
      const version = proposal.body.chapterVersion
      requireEdition(syncEngine, captured.editSeq, version)
      await verifyBeforeInsertion(settings.read, proposal.body, proposal.result, signal)
      signal.throwIfAborted()
      current()
      requireEdition(syncEngine, captured.editSeq, version)
      const change = buildInsertion(editor.state, captured.anchor, proposal.prose)
      if (typeof change === 'string') return update({ ...proposal, insertIssue: change === 'too-large' ? 'tooLarge' : 'invalid' })
      const returnFocus = panel.current?.contains(document.activeElement)
      // Finish this flow before dispatch: the normal editor update immediately
      // increments the edit sequence and schedules autosave for authored prose.
      target.current = undefined
      setView(undefined)
      editor.view.dispatch(change.scrollIntoView())
      editor.view.dispatch(closeHistory(editor.state.tr))
      if (returnFocus) editor.commands.focus(undefined, { scrollIntoView: false })
    })
  }

  const issue = view?.kind === 'error' ? view.issue : undefined
  const proposal = view?.kind === 'proposal' ? view.proposal : undefined
  const partial = view?.kind === 'empty' ? view.partial : proposal?.result.partialContext
  const status = work === 'generate' ? text.working : work === 'passage' ? text.loading : work === 'accept' ? text.checking
    : view?.kind === 'empty' ? text.noContext : proposal ? text.title : ''
  const toggle = (
    <button ref={button} type="button" className={`${quiet} font-sans writing-continuation-toggle`}
      aria-expanded={!!view} aria-controls={view ? panelId : undefined} disabled={locked}
      onKeyDown={(event) => { if (event.key === 'Escape' && view) dismiss() }}
      onClick={view ? dismiss : disclose}>{text.help}</button>
  )
  return { toggle, review: view && (
    <section ref={panel} className="writing-continuation font-sans text-sm text-secondary-ink" id={panelId} aria-labelledby={panelId + '-heading'}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); dismiss() } }}>
      <h3 ref={heading} tabIndex={-1} id={panelId + '-heading'} className="scroll-mt-32 sm:scroll-mt-24 font-semibold text-ink">
        {proposal ? text.title : text.help}
      </h3>
      <p role="status" className={view.kind === 'working' || view.kind === 'empty' || (work && proposal) ? undefined : 'sr-only'}>{status}</p>
      {issue && <p role="alert">{text.issues[issue]}</p>}
      {partial && <p>{text.partial}</p>}
      {view.kind === 'disclose' && (
        <div>
          <p>{text.disclosure}</p>
          <a href="/privacy" target="_blank" rel="noopener noreferrer"
            className={`${quiet} mt-1 -ms-2 underline underline-offset-4`}>{text.privacyNewTab}</a>
        </div>
      )}
      {proposal && (
        <>
          {proposal.result.observation && <p dir="auto">{proposal.result.observation}</p>}
          {proposal.result.citation ? (
            <>
              <blockquote className="writing-continuation-quote" dir="auto">“{proposal.result.citation.quote}”</blockquote>
              <button type="button" className={`${quiet} w-fit underline underline-offset-4`}
                aria-expanded={!!proposal.passage} aria-controls={proposal.passage ? panelId + '-passage' : undefined}
                aria-disabled={!!work} onClick={() => inspect(proposal)}>{proposal.passage ? text.hide : text.view}</button>
              {proposal.passage && (
                <figure id={panelId + '-passage'} className="writing-continuation-passage">
                  <figcaption className="font-medium">
                    {settings.volumeTitle(proposal.passage.volumeId) && <><bdi>{settings.volumeTitle(proposal.passage.volumeId)}</bdi>{' / '}</>}
                    <bdi>{proposal.passage.chapterTitle}</bdi>
                  </figcaption>
                  <blockquote className="writing-continuation-quote" dir="auto">
                    {proposal.passage.before}<mark>{proposal.passage.quote}</mark>{proposal.passage.after}
                  </blockquote>
                </figure>
              )}
            </>
          ) : <p>{text.noMatch}</p>}
          {proposal.editing ? (
            <label className="grid gap-1">
              {text.prose}
              <textarea ref={edit} autoComplete="off" className="writing-continuation-input" value={proposal.prose} dir="auto" rows={4}
                readOnly={!!work} onChange={(event) => update({ ...proposal, prose: event.target.value, insertIssue: undefined })} />
            </label>
          ) : <p className="writing-continuation-prose" dir="auto">{proposal.prose || text.empty}</p>}
          {proposal.insertIssue && <p role="alert">{text[proposal.insertIssue]}</p>}
        </>
      )}
      <div className="writing-continuation-actions">
        {view.kind === 'disclose' && <button type="button" className={action} onClick={generate}>{text.send}</button>}
        {proposal && (
          <>
            <button type="button" className={action} aria-disabled={!!work || !proposal.prose.trim()}
              onClick={() => accept(proposal)}>{text.accept}</button>
            <button type="button" className={quiet} aria-disabled={!!work}
              onClick={() => { if (!task.current) update({ ...proposal, editing: !proposal.editing }) }}>
              {proposal.editing ? text.preview : text.edit}
            </button>
          </>
        )}
        <button type="button" className={quiet} onClick={dismiss}>{proposal ? text.reject : text.close}</button>
        {proposal && <button type="button" className={quiet} aria-disabled={!!work}
          onClick={generate}>{text.regenerate}</button>}
        {(issue || view.kind === 'empty') && <button type="button" className={quiet}
          onClick={disclose}>{issue === 'stale' ? text.regenerate : text.retry}</button>}
      </div>
    </section>
  ) }
}
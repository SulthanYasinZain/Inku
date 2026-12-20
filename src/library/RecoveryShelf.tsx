import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EditorDialog } from '../editor/EditorDialog'
import { downloadDraft } from '../editor/downloadDraft'
import { acquireChapterLease } from '../editor/locks'
import { discardDraft, listDrafts, readDraft, type RecoveryDraft } from '../editor/recovery'
import { buttonClass, detailClass, quietClass } from '../ui'
import { storyHref } from './api'
import type { LibraryCopy } from './copy'

const action = `${quietClass} px-2 text-sm underline underline-offset-4`

export function RecoveryShelf({ userId, storyIds, text }: {
  userId: string
  storyIds: ReadonlySet<string>
  text: LibraryCopy
}) {
  const [drafts, setDrafts] = useState<RecoveryDraft[]>([])
  const [confirm, setConfirm] = useState<RecoveryDraft>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<'draftUnavailable' | 'draftInUse' | 'draftChanged' | 'draftStorageError'>()
  const [loadFailed, setLoadFailed] = useState(false)
  const lifetime = useRef<AbortController>(null)

  useLayoutEffect(() => {
    const abort = new AbortController()
    lifetime.current = abort
    return () => abort.abort()
  }, [])

  useEffect(() => {
    let revision = 0
    function refresh() {
      const request = ++revision
      void listDrafts(userId).then((rows) => {
        if (request !== revision) return
        setDrafts(rows)
        setLoadFailed(false)
      }, () => {
        if (request === revision) setLoadFailed(true)
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      revision++
      window.removeEventListener('focus', refresh)
    }
  }, [userId])

  async function act(draft: RecoveryDraft, mode: 'download' | 'discard') {
    const signal = lifetime.current?.signal
    if (busy || !signal || signal.aborted) return
    setBusy(true)
    setNotice(undefined)
    const lease = await acquireChapterLease(userId, draft.chapterId, signal)
    try {
      if (signal.aborted) return
      if (!lease) {
        setNotice('draftInUse')
        return
      }
      const current = await readDraft(draft)
      if (signal.aborted) return
      if (!current) {
        setNotice('draftUnavailable')
      } else if (mode === 'download') {
        downloadDraft(current)
      } else if (current.writerId !== draft.writerId || current.editSeq !== draft.editSeq || !await discardDraft(draft)) {
        setNotice('draftChanged')
      }
      const rows = await listDrafts(userId)
      if (signal.aborted) return
      setDrafts(rows)
      setConfirm(undefined)
    } catch {
      if (!signal.aborted) setNotice('draftStorageError')
    } finally {
      lease?.release()
      if (!signal.aborted) setBusy(false)
    }
  }

  if (!drafts.length && !loadFailed && !notice) return null
  return (
    <section className="mt-12 border-t border-hairline pt-6" aria-labelledby="device-drafts-heading">
      <h2 id="device-drafts-heading" className="font-serif text-2xl leading-heading tracking-heading">{text.deviceDrafts}</h2>
      {loadFailed && <p role="status" className={`mt-2 ${detailClass}`}>{text.draftStorageError}</p>}
      {notice && !confirm && <p role="status" className={`mt-2 ${detailClass}`}>{text[notice]}</p>}
      <ul role="list" className="mt-3 divide-y divide-hairline">
        {drafts.map((draft) => {
          const storyAvailable = storyIds.has(draft.storyId)
          return (
            <li key={`${draft.storyId}:${draft.chapterId}`} className="flex flex-wrap items-center justify-between gap-x-4 py-3">
              <div className="min-w-0">
                <h3 className="wrap-anywhere font-serif text-lg"><bdi>{draft.title}</bdi></h3>
                <p className={detailClass}>{!storyAvailable ? text.draftStoryMissing : draft.conflict ? text.draftConflict : text.draftPending}</p>
              </div>
              <div role="group" aria-label={draft.title} className="flex flex-wrap gap-x-1">
                {storyAvailable && <a className={action} href={`${storyHref(draft.storyId)}?chapter=${encodeURIComponent(draft.chapterId)}`}>
                  {text.draftOpen}
                </a>}
                <button type="button" className={action} disabled={busy} onClick={() => void act(draft, 'download')}>{text.draftDownload}</button>
                <button type="button" className={`${quietClass} px-2 text-sm`} disabled={busy} aria-haspopup="dialog"
                  onClick={() => { setNotice(undefined); setConfirm(draft) }}>{text.draftDiscard}</button>
              </div>
            </li>
          )
        })}
      </ul>
      {confirm && (
        <EditorDialog title={text.draftDiscardTitle} body={text.draftDiscardBody} locked={busy} onClose={() => setConfirm(undefined)}>
          <p className={`mt-3 wrap-anywhere ${detailClass}`}><bdi>{confirm.title}</bdi></p>
          {notice && <p role="alert" className={`mt-2 ${detailClass}`}>{text[notice]}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${quietClass} px-3 text-sm`} disabled={busy} onClick={() => setConfirm(undefined)}>{text.cancel}</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void act(confirm, 'discard')}>{text.draftDiscard}</button>
          </div>
        </EditorDialog>
      )}
    </section>
  )
}

import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Language } from '../i18n'
import { buttonClass, detailClass, quietClass } from '../ui'
import { downloadText } from './downloadDraft'
import { STORY_EXPORT_FORMATS, type StoryExportFormat } from './exportFormats'
import { assembleStoryExport } from './storyExport'

export const exportCopy = {
  id: {
    action: 'Ekspor',
    heading: 'Ekspor cerita',
    savedNote: 'TXT, EPUB, dan DOCX hanya berisi naskah yang tersimpan di akun. Catatan, hubungan, tautan ke teks bab, dan kutipan tersimpan di Katalog cerita tidak disertakan, begitu juga draf yang belum tersinkron dan salinan konflik. EPUB dan DOCX mempertahankan judul, penekanan, dan baris baru.',
    localNote: 'Unduhan bab menyertakan teks yang terlihat saat ini, termasuk perubahan yang belum tersimpan.',
    formatLegend: 'Format',
    formats: { txt: 'Teks (.txt)', epub: 'EPUB (.epub)', docx: 'Word (.docx)' },
    story: 'Unduh cerita dari akun',
    chapter: 'Unduh bab ini',
    savedChapter: 'Unduh versi tersimpan bab ini',
    working: 'Menyiapkan unduhan…',
    failed: 'Cerita tidak dapat diunduh. Periksa koneksi atau coba lagi jika cerita berubah.',
    blocked: 'Bab ini belum tersimpan ke akun. Selesaikan masalah penyimpanan dan coba lagi, atau unduh bab ini.',
  },
  en: {
    action: 'Export',
    heading: 'Export story',
    savedNote: 'TXT, EPUB, and DOCX contain only the manuscript saved to your account. They exclude Story deck notes, relationships, passage links, and saved quotes, as well as unsynced drafts and conflict copies. EPUB and DOCX preserve headings, emphasis, and line breaks.',
    localNote: 'The chapter download includes the text you see now, including unsaved changes.',
    formatLegend: 'Format',
    formats: { txt: 'Text (.txt)', epub: 'EPUB (.epub)', docx: 'Word (.docx)' },
    story: 'Download account-saved story',
    chapter: 'Download this chapter',
    savedChapter: 'Download saved chapter',
    working: 'Preparing download…',
    failed: 'Couldn’t download the story. Check your connection or try again if the story changed.',
    blocked: 'This chapter hasn’t synced to your account. Resolve the save issue and try again, or download this chapter.',
  },
}

export function ExportActions({ storyId, text, descriptionId, cancelText, onClose, read, prepare, isCurrent, downloadChapter, savedChapter }: {
  storyId: string
  text: (typeof exportCopy)[Language]
  descriptionId?: string
  cancelText: string
  onClose: () => void
  read: (path: string, signal: AbortSignal) => Promise<unknown>
  prepare?: (signal: AbortSignal) => Promise<boolean>
  isCurrent?: () => boolean
  downloadChapter?: () => void
  savedChapter?: boolean
}) {
  const [format, setFormat] = useState<StoryExportFormat>('epub')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'blocked' | 'failed'>()
  const flight = useRef<AbortController>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const formatName = useId()

  useLayoutEffect(() => {
    const stop = () => flight.current?.abort()
    const dialog = cancelButton.current?.closest('dialog')
    cancelButton.current?.focus()
    dialog?.addEventListener('cancel', stop)
    window.addEventListener('pagehide', stop)
    return () => {
      stop()
      dialog?.removeEventListener('cancel', stop)
      window.removeEventListener('pagehide', stop)
    }
  }, [])

  async function exportStory() {
    if (flight.current) return
    const attempt = new AbortController()
    const { signal } = attempt
    flight.current = attempt
    setError(undefined)
    setBusy(true)
    cancelButton.current?.focus()
    try {
      if (prepare && !await prepare(signal)) {
        if (!signal.aborted) setError('blocked')
        return
      }
      const { title, blob } = await assembleStoryExport(storyId, read, signal, format)
      signal.throwIfAborted()
      if (isCurrent && !isCurrent()) return
      downloadText(title, blob, format)
      onClose()
    } catch {
      if (!signal.aborted) setError('failed')
    } finally {
      flight.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <>
      {descriptionId && <p id={descriptionId} className={`mt-3 ${detailClass}`}>{text.savedNote}</p>}
      {downloadChapter && !savedChapter && <p className={`mt-2 ${detailClass}`}>{text.localNote}</p>}
      <fieldset className="mt-4 min-w-0" disabled={busy}>
        <legend className="text-sm font-semibold">{text.formatLegend}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {STORY_EXPORT_FORMATS.map((option) => (
            <label key={option} className="export-format-option">
              <input className="sr-only" type="radio" name={formatName} value={option}
                checked={format === option} onChange={() => { setFormat(option); setError(undefined) }} />
              {text.formats[option]}
            </label>
          ))}
        </div>
      </fieldset>
      {busy && <p role="status" className={`mt-3 ${detailClass}`}>{text.working}</p>}
      {error && <p role="alert" className={`mt-3 ${detailClass}`}>{text[error]}</p>}
      {downloadChapter && (
        <button type="button" className={`${quietClass} mt-3 px-3 text-sm underline underline-offset-4`}
          disabled={busy} onClick={downloadChapter}>{savedChapter ? text.savedChapter : text.chapter}</button>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button ref={cancelButton} data-initial-focus type="button" className={`${quietClass} px-4 text-sm`}
          onClick={() => { flight.current?.abort(); onClose() }}>{cancelText}</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void exportStory()}>
          {text.story}
        </button>
      </div>
    </>
  )
}

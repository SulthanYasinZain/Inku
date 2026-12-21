import type { ProseDocument } from '../../shared/document'
import { chapterTextBlob, textFileName } from './recoveryCopy'

export function downloadText(title: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = textFileName(title)
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function downloadDraft({ title, content }: { title: string; content: ProseDocument }) {
  downloadText(title, chapterTextBlob(title, content))
}

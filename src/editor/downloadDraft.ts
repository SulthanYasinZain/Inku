import type { ProseDocument } from '../../shared/document'
import { storyFileName, type StoryExportFormat } from './exportFormats'
import { chapterTextBlob } from './recoveryCopy'

export function downloadText(title: string, blob: Blob, format: StoryExportFormat = 'txt') {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = storyFileName(title, format)
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function downloadDraft({ title, content }: { title: string; content: ProseDocument }) {
  downloadText(title, chapterTextBlob(title, content))
}

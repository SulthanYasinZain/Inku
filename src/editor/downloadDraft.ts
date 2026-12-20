import type { RecoveryDraft } from './recovery'
import { plainText } from './recoveryCopy'

export function downloadDraft(draft: Pick<RecoveryDraft, 'title' | 'content'>) {
  const url = URL.createObjectURL(new Blob([plainText(draft.title, draft.content)], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  const name = draft.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().replace(/[. ]+$/, '')
  link.download = `${Array.from(name || 'Inku').slice(0, 100).join('')}.txt`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// The node test project has no DOM lib (see tsconfig.node.json); Vite
// transforms these .tsx modules at runtime and the app project typechecks them.
// @ts-expect-error -- .tsx import under a DOM-less test project
import { RestoreConfirmation, VersionDiff, VersionHistory, versionHistoryCopy } from '../src/editor/VersionHistory'
import { languages } from '../src/i18n'
import type { requestStoryApi } from '../src/library/api'
import type { VersionComparisonRow } from '../shared/versionComparison'

const request = (async <T,>() => undefined as T) as <T>(path: string, options?: Parameters<typeof requestStoryApi>[2]) => Promise<T>

const rows: VersionComparisonRow[] = [
  { kind: 'unchanged', block: { kind: 'paragraph', level: null, text: 'Mara waited.' } },
  {
    kind: 'changed',
    before: { kind: 'heading', level: 2, text: 'Old harbor' },
    after: { kind: 'heading', level: 2, text: 'New harbor' },
  },
  { kind: 'added', block: { kind: 'paragraph', level: null, text: 'The bell rang.' } },
  { kind: 'removed', block: { kind: 'paragraph', level: null, text: 'The fog held.' } },
  { kind: 'added', block: { kind: 'paragraph', level: null, text: '' } },
]

describe('M41/M42 bilingual version history copy', () => {
  it('keeps every label complete and parallel in both languages', () => {
    const keys = Object.keys(versionHistoryCopy.en).sort()
    for (const language of languages) {
      expect(Object.keys(versionHistoryCopy[language]).sort()).toEqual(keys)
      for (const [key, value] of Object.entries(versionHistoryCopy[language])) {
        if (typeof value === 'string') expect(value.trim(), key).not.toBe('')
        else expect(typeof value, key).toBe('function')
      }
    }
    expect(versionHistoryCopy.en.version(4)).toBe('Version 4')
    expect(versionHistoryCopy.id.version(4)).toBe('Versi 4')
    expect(versionHistoryCopy.en.heading(2)).toBe('Heading 2')
    expect(versionHistoryCopy.id.heading(2)).toBe('Judul tingkat 2')
    expect(versionHistoryCopy.en.restoreVersion(4)).toBe('Restore Version 4')
    expect(versionHistoryCopy.id.restoreVersion(4)).toBe('Pulihkan Versi 4')
    expect(versionHistoryCopy.en.restored(4)).toBe('Version 4 was restored as the new current chapter.')
    expect(versionHistoryCopy.id.restored(4)).toBe('Versi 4 dipulihkan sebagai bab saat ini yang baru.')
  })

  it('names the core controls and read-only scope in both languages', () => {
    expect([
      versionHistoryCopy.en.action, versionHistoryCopy.en.title, versionHistoryCopy.en.from,
      versionHistoryCopy.en.to, versionHistoryCopy.en.current, versionHistoryCopy.en.close,
      versionHistoryCopy.en.unchanged, versionHistoryCopy.en.added, versionHistoryCopy.en.removed,
      versionHistoryCopy.en.before, versionHistoryCopy.en.after, versionHistoryCopy.en.restore,
      versionHistoryCopy.en.cancel, versionHistoryCopy.en.restoring, versionHistoryCopy.en.reloadVersions,
    ]).toEqual([
      'History', 'Version history', 'Compare from', 'Compare to', 'Current', 'Close',
      'Unchanged', 'Added', 'Removed', 'Before', 'After', 'Restore',
      'Cancel', 'Restoring…', 'Reload versions',
    ])
    expect([
      versionHistoryCopy.id.action, versionHistoryCopy.id.title, versionHistoryCopy.id.from,
      versionHistoryCopy.id.to, versionHistoryCopy.id.current, versionHistoryCopy.id.close,
      versionHistoryCopy.id.unchanged, versionHistoryCopy.id.added, versionHistoryCopy.id.removed,
      versionHistoryCopy.id.before, versionHistoryCopy.id.after, versionHistoryCopy.id.restore,
      versionHistoryCopy.id.cancel, versionHistoryCopy.id.restoring, versionHistoryCopy.id.reloadVersions,
    ]).toEqual([
      'Riwayat', 'Riwayat versi', 'Bandingkan dari', 'Bandingkan dengan', 'Saat ini', 'Tutup',
      'Tidak berubah', 'Ditambahkan', 'Dihapus', 'Sebelum', 'Sesudah', 'Pulihkan',
      'Batal', 'Memulihkan…', 'Muat ulang versi',
    ])
    expect(versionHistoryCopy.en.note).toMatch(/saved versions.*Unsaved edits and conflict copies are not included/i)
    expect(versionHistoryCopy.id.note).toMatch(/versi bab yang tersimpan.*belum tersimpan dan salinan konflik tidak disertakan/i)
    expect(versionHistoryCopy.en.noChanges).toMatch(/No prose differences/)
    expect(versionHistoryCopy.id.noChanges).toMatch(/Tidak ada perbedaan naskah/)
  })

  it('states the exact restore consequences and blocked/error conditions in both languages', () => {
    expect(versionHistoryCopy.en.restoreConfirm(3)).toMatch(/Restore Version 3 as the new current chapter/)
    expect(versionHistoryCopy.en.restoreConfirm(3)).toMatch(/current saved version stays in history/)
    expect(versionHistoryCopy.en.restoreConfirm(3)).toMatch(/replaces the saved title and text/)
    expect(versionHistoryCopy.en.restoreConfirm(3)).toMatch(/unsaved edits and conflict copies are not included/)
    expect(versionHistoryCopy.id.restoreConfirm(3)).toMatch(/Pulihkan Versi 3 sebagai bab saat ini/)
    expect(versionHistoryCopy.id.restoreConfirm(3)).toMatch(/Versi tersimpan saat ini tetap ada di riwayat/)
    expect(versionHistoryCopy.id.restoreConfirm(3)).toMatch(/perubahan yang belum tersimpan dan salinan konflik tidak disertakan/)
    for (const phrase of ['restoreBlockedUnsaved', 'restoreBlockedReadonly', 'restoreBlockedSync', 'restoreBlockedOffline'] as const) {
      expect(versionHistoryCopy.en[phrase].trim()).not.toBe('')
      expect(versionHistoryCopy.id[phrase].trim()).not.toBe('')
    }
    for (const phrase of ['restoreConflict', 'restoreMissing', 'restoreFailed'] as const) {
      expect(versionHistoryCopy.en[phrase]).toMatch(/Reload the saved versions/)
      expect(versionHistoryCopy.id[phrase]).toMatch(/Muat ulang versi tersimpan/)
    }
  })
})

describe('M41 readable comparison rendering', () => {
  it.each(['en', 'id'] as const)('renders labeled, readable diff rows in %s', (language) => {
    const markup = renderToStaticMarkup(createElement(VersionDiff, { language, rows }))
    const text = versionHistoryCopy[language]

    expect(markup).toContain(text.unchanged)
    expect(markup).toContain(text.before)
    expect(markup).toContain(text.after)
    expect(markup).toContain(text.added)
    expect(markup).toContain(text.removed)
    expect(markup).toContain('Mara waited.')
    expect(markup).toContain('Old harbor')
    expect(markup).toContain('New harbor')
    expect(markup).toContain('The bell rang.')
    expect(markup).toContain('The fog held.')
    expect(markup).toContain('dir="auto"')
    expect(markup).toContain(text.heading(2))
    expect(markup).toContain(text.empty)
    expect(markup).toContain('role="list"')
  })

  it('announces an unchanged comparison instead of inventing differences', () => {
    const same: VersionComparisonRow[] = [
      { kind: 'unchanged', block: { kind: 'paragraph', level: null, text: 'Still here.' } },
    ]
    for (const language of languages) {
      const markup = renderToStaticMarkup(createElement(VersionDiff, { language, rows: same }))
      expect(markup).toContain(versionHistoryCopy[language].noChanges)
      expect(markup).toContain('role="status"')
      expect(markup).not.toContain('Still here.')
      expect(renderToStaticMarkup(createElement(VersionDiff, { language, rows: [] }))).toContain(versionHistoryCopy[language].noChanges)
    }
  })

  it.each(['en', 'id'] as const)('starts the history dialog in a loading state in %s', (language) => {
    const markup = renderToStaticMarkup(createElement(VersionHistory, {
      language,
      chapterId: 'chapter-1',
      trigger: { current: null },
      request,
      onRestored: () => {},
      onClose: () => {},
    }))
    const text = versionHistoryCopy[language]

    expect(markup).toContain('<dialog')
    expect(markup).toContain('aria-labelledby=')
    expect(markup).toContain('aria-describedby=')
    expect(markup).toContain(text.title)
    expect(markup).toContain(text.note)
    expect(markup).toContain(text.loading)
    expect(markup).toContain(text.close)
    expect(markup).toContain('role="status"')
  })
})

describe('M42 explicit restore confirmation rendering', () => {
  it.each(['en', 'id'] as const)('asks for explicit confirmation before restoring in %s', (language) => {
    const markup = renderToStaticMarkup(createElement(RestoreConfirmation, {
      language, target: 3, restoring: false, onCancel: () => {}, onConfirm: () => {}, onReload: () => {},
    }))
    const text = versionHistoryCopy[language]

    expect(markup).toContain('aria-labelledby=')
    expect(markup).toContain(text.restoreVersion(3))
    expect(markup).toContain(text.restoreConfirm(3))
    expect(markup).toContain(text.cancel)
    expect(markup).not.toContain('disabled=')
    expect(markup).not.toContain(text.reloadVersions)
  })

  it.each(['en', 'id'] as const)('explains blocked states and disables confirmation in %s', (language) => {
    const text = versionHistoryCopy[language]
    for (const [blocked, message] of [
      ['unsaved', text.restoreBlockedUnsaved],
      ['readonly', text.restoreBlockedReadonly],
      ['sync', text.restoreBlockedSync],
      ['offline', text.restoreBlockedOffline],
    ] as const) {
      const markup = renderToStaticMarkup(createElement(RestoreConfirmation, {
        language, target: 2, blocked, restoring: false, onCancel: () => {}, onConfirm: () => {}, onReload: () => {},
      }))
      expect(markup).toContain(message)
      expect(markup).toContain('role="status"')
      expect(markup).toContain('disabled=')
    }
  })

  it.each(['en', 'id'] as const)('shows honest retry/reload guidance for failed restores in %s', (language) => {
    const text = versionHistoryCopy[language]
    for (const [error, message] of [
      ['conflict', text.restoreConflict],
      ['missing', text.restoreMissing],
      ['failed', text.restoreFailed],
    ] as const) {
      const markup = renderToStaticMarkup(createElement(RestoreConfirmation, {
        language, target: 2, restoring: false, error, onCancel: () => {}, onConfirm: () => {}, onReload: () => {},
      }))
      expect(markup).toContain('role="alert"')
      expect(markup).toContain(message)
      expect(markup).toContain(text.reloadVersions)
      expect(markup).not.toContain(text.restoring)
    }
  })

  it.each(['en', 'id'] as const)('locks the confirmation while restoring in %s', (language) => {
    const text = versionHistoryCopy[language]
    const markup = renderToStaticMarkup(createElement(RestoreConfirmation, {
      language, target: 2, restoring: true, onCancel: () => {}, onConfirm: () => {}, onReload: () => {},
    }))
    expect(markup).toContain(text.restoring)
    expect(markup.match(/disabled=""/g)).toHaveLength(2)
  })
})

describe('M42 version history integration contract', () => {
  const historySource = readFileSync('src/editor/VersionHistory.tsx', 'utf8')
  const workspaceSource = readFileSync('src/editor/WritingWorkspace.tsx', 'utf8')

  it('reads saved versions and restores only through one explicit confirmed POST', () => {
    expect(historySource).toContain('/api/chapters/${encodeURIComponent(chapterId)}/versions')
    expect(historySource).toContain('${base}/${fromVersion}')
    expect(historySource).toContain('${base}/${toVersion}')
    expect(historySource).toContain('/api/chapters/${encodeURIComponent(chapterId)}/versions/${target}/restore')
    expect(historySource).toContain("method: 'POST', body: { version: list.currentVersion }")
    expect(historySource).toContain("cache: 'no-store'")
    expect(historySource).toContain('compareChapterVersions(before.content, after.content)')
    expect(historySource).toContain('new AbortController()')
    expect(historySource).toContain('showModal()')
    expect(historySource).toContain('onCancel=')
    expect(historySource).toContain('suppressSave')
    expect(historySource).toContain('RestoreConfirmation')
    expect(historySource).toContain('if (restoring || restoreBlocked || restoreTarget === undefined')
    expect(historySource).toContain('onRestored(restored)')
    expect(historySource.match(/onRestored\(/g)).toHaveLength(1)
    expect(historySource).not.toMatch(/method:\s*'(PUT|PATCH|DELETE)'/)
  })

  it('offers restore only for archived versions, requires confirmation, and blocks unsafe states', () => {
    expect(historySource).toContain('!entry.current && (')
    expect(historySource).toContain('aria-label={text.restoreVersion(entry.version)}')
    expect(historySource).toContain('disabled={restoring || !!restoreBlocked}')
    expect(historySource).toContain('restoreTarget !== undefined')
    expect(historySource).toContain('restoreError')
    expect(historySource).toContain('reloadVersions')
    expect(historySource).toContain('setRestoreTarget(undefined)')
    expect(historySource).not.toContain('compareChapterVersions(restored')
  })

  it('applies a confirmed restore to the editor with live-state guards and a visible notice', () => {
    expect(workspaceSource).toContain('ChapterRestored')
    expect(workspaceSource).toContain('restoreBlocked')
    expect(workspaceSource).toContain("open?.mode === 'read-only' || !sync.current ? 'readonly'")
    expect(workspaceSource).toContain("dirty || syncState?.saving ? 'unsaved'")
    expect(workspaceSource).toContain("syncState?.offline ? 'offline'")
    expect(workspaceSource).toContain('async function applyRestoredChapter(restored: ChapterRestored)')
    expect(workspaceSource).toContain('editor.chapterId !== restored.id || editor.state.dirty || busyRef.current')
    expect(workspaceSource).toContain('openChapter(restored.id, undefined, false, restored)')
    expect(workspaceSource).toContain('setRestoreNotice(restored.restoredFrom)')
    expect(workspaceSource).toContain('versionHistoryCopy[language].restored(restoreNotice)')
    expect(workspaceSource).toContain('onRestored={(restored) => void applyRestoredChapter(restored)}')
  })

  it('exposes an active, chapter-scoped History trigger and closes it when the session ends', () => {
    expect(workspaceSource).toContain("import { VersionHistory, versionHistoryCopy, type VersionRestoreBlock } from './VersionHistory'")
    expect(workspaceSource).toContain("{ kind: 'history'; chapterId: string; sessionId: string }")
    expect(workspaceSource).toContain('versionHistoryCopy[language].action')
    expect(workspaceSource).toContain("setDialog({ kind: 'history', chapterId: open.chapter.id, sessionId })")
    expect(workspaceSource).toContain("dialog?.kind === 'history' && dialog.sessionId === sessionId && access === 'active'")
    expect(workspaceSource).toContain('<VersionHistory key={`${dialog.chapterId}:${sessionId}`}')
    expect(workspaceSource).toContain('trigger={historyTrigger} request={request} restoreBlocked={restoreBlocked}')
  })
})

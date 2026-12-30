import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
// The node test project has no DOM lib (see tsconfig.node.json); Vite
// transforms these .tsx modules at runtime and the app project typechecks them.
// @ts-expect-error -- .tsx import under a DOM-less test project
import { VersionDiff, VersionHistory, versionHistoryCopy } from '../src/editor/VersionHistory'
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

describe('M41 bilingual version history copy', () => {
  it('keeps every label complete and parallel in both languages', () => {
    const keys = Object.keys(versionHistoryCopy.en).sort()
    for (const language of languages) {
      expect(Object.keys(versionHistoryCopy[language]).sort()).toEqual(keys)
      for (const value of Object.values(versionHistoryCopy[language])) {
        if (typeof value === 'string') expect(value.trim()).not.toBe('')
      }
    }
    expect(versionHistoryCopy.en.version(4)).toBe('Version 4')
    expect(versionHistoryCopy.id.version(4)).toBe('Versi 4')
    expect(versionHistoryCopy.en.heading(2)).toBe('Heading 2')
    expect(versionHistoryCopy.id.heading(2)).toBe('Judul tingkat 2')
  })

  it('names the core controls and read-only scope in both languages', () => {
    expect([
      versionHistoryCopy.en.action, versionHistoryCopy.en.title, versionHistoryCopy.en.from,
      versionHistoryCopy.en.to, versionHistoryCopy.en.current, versionHistoryCopy.en.close,
      versionHistoryCopy.en.unchanged, versionHistoryCopy.en.added, versionHistoryCopy.en.removed,
      versionHistoryCopy.en.before, versionHistoryCopy.en.after,
    ]).toEqual([
      'History', 'Version history', 'Compare from', 'Compare to', 'Current', 'Close',
      'Unchanged', 'Added', 'Removed', 'Before', 'After',
    ])
    expect([
      versionHistoryCopy.id.action, versionHistoryCopy.id.title, versionHistoryCopy.id.from,
      versionHistoryCopy.id.to, versionHistoryCopy.id.current, versionHistoryCopy.id.close,
      versionHistoryCopy.id.unchanged, versionHistoryCopy.id.added, versionHistoryCopy.id.removed,
      versionHistoryCopy.id.before, versionHistoryCopy.id.after,
    ]).toEqual([
      'Riwayat', 'Riwayat versi', 'Bandingkan dari', 'Bandingkan dengan', 'Saat ini', 'Tutup',
      'Tidak berubah', 'Ditambahkan', 'Dihapus', 'Sebelum', 'Sesudah',
    ])
    expect(versionHistoryCopy.en.note).toMatch(/saved versions.*Unsaved edits and conflict copies are not included/i)
    expect(versionHistoryCopy.id.note).toMatch(/versi bab yang tersimpan.*belum tersimpan dan salinan konflik tidak disertakan/i)
    expect(versionHistoryCopy.en.noChanges).toMatch(/No prose differences/)
    expect(versionHistoryCopy.id.noChanges).toMatch(/Tidak ada perbedaan naskah/)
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

describe('M41 version history integration contract', () => {
  const historySource = readFileSync('src/editor/VersionHistory.tsx', 'utf8')
  const workspaceSource = readFileSync('src/editor/WritingWorkspace.tsx', 'utf8')

  it('reads saved versions and details without mutating or restoring the manuscript', () => {
    expect(historySource).toContain('/api/chapters/${encodeURIComponent(chapterId)}/versions')
    expect(historySource).toContain('${base}/${fromVersion}')
    expect(historySource).toContain('${base}/${toVersion}')
    expect(historySource).toContain("cache: 'no-store'")
    expect(historySource).toContain('compareChapterVersions(before.content, after.content)')
    expect(historySource).toContain('new AbortController()')
    expect(historySource).toContain('showModal()')
    expect(historySource).toContain('onCancel=')
    expect(historySource).toContain('suppressSave')
    expect(historySource).not.toMatch(/method:\s*'(POST|PUT|PATCH|DELETE)'/)
    expect(historySource.toLowerCase()).not.toContain('restore')
  })

  it('exposes an active, chapter-scoped History trigger and closes it when the session ends', () => {
    expect(workspaceSource).toContain("import { VersionHistory, versionHistoryCopy } from './VersionHistory'")
    expect(workspaceSource).toContain("{ kind: 'history'; chapterId: string; sessionId: string }")
    expect(workspaceSource).toContain('versionHistoryCopy[language].action')
    expect(workspaceSource).toContain("setDialog({ kind: 'history', chapterId: open.chapter.id, sessionId })")
    expect(workspaceSource).toContain("dialog?.kind === 'history' && dialog.sessionId === sessionId && access === 'active'")
    expect(workspaceSource).toContain('<VersionHistory key={`${dialog.chapterId}:${sessionId}`}')
    expect(workspaceSource).toContain('trigger={historyTrigger} request={request} onClose={() => setDialog(undefined)}')
  })
})

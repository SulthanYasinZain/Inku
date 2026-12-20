import { expect, it } from 'vitest'
import { copyTitle, plainText } from '../src/editor/recoveryCopy'

it('exports Unicode title, headings, blank paragraphs and hard breaks as readable plain text', () => {
  expect(plainText('Malam 🌙', {
    type: 'doc', content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Awal' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Sejuk', marks: [{ type: 'bold' }] },
        { type: 'hardBreak' }, { type: 'text', text: 'dan gelap' }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'Akhir' }] },
    ],
  })).toBe('Malam 🌙\n\nAwal\n\nSejuk\ndan gelap\n\n\n\nAkhir\n')
})

it('bounds copy titles in Unicode code points and always retains the localized label', () => {
  const title = copyTitle('🌙'.repeat(200), 'salinan konflik')
  expect(Array.from(title)).toHaveLength(200)
  expect(title.endsWith(' (salinan konflik)')).toBe(true)
  expect(title).not.toContain('\ufffd')
})
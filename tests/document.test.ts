import { describe, expect, it } from 'vitest'
import { DEFAULT_DOC, DOCUMENT_NODE_LIMIT, measureBytes, validateDocument } from '../shared/document'

const doc = (...content: unknown[]) => ({ type: 'doc', content })
const paragraph = (...content: unknown[]) => ({ type: 'paragraph', content })
const text = { type: 'text', text: 'Pagi, 世界 🪶' }

describe('prose document validation', () => {
  it('accepts empty documents and prose with approved headings, marks and inline breaks', () => {
    for (const value of [
      DEFAULT_DOC, doc(), doc(paragraph()),
      doc(...[1, 2, 3].map((level) => ({ type: 'heading', attrs: { level }, content: [text] })),
        paragraph(
          { ...text, marks: ['bold', 'italic', 'underline', 'strike'].map((type) => ({ type })) },
          { type: 'hardBreak', marks: [{ type: 'bold' }] },
          text,
        )),
    ]) expect(validateDocument(value)).toBe(true)
  })

  it.each([
    null, [], 'doc', {}, { type: 'doc' }, { type: 'doc', content: {} },
    { ...doc(), attrs: {} }, doc(text), doc({ type: 'hardBreak' }),
    doc({ type: 'heading' }), doc({ type: 'heading', attrs: { level: 4 } }),
    doc({ type: 'heading', attrs: { level: '1' } }),
    doc({ type: 'heading', attrs: { level: 1, id: 'no' } }),
    doc({ type: 'blockquote', content: [paragraph()] }), doc(paragraph(paragraph())),
    doc({ type: 'paragraph', content: 'no' }), doc({ type: 'paragraph', attrs: {} }),
    doc(paragraph({ ...text, text: 10 })), doc(paragraph({ ...text, text: '' })),
    doc(paragraph({ ...text, content: [] })), doc(paragraph({ ...text, attrs: {} })),
    doc(paragraph({ type: 'hardBreak', text: 'no' })),
    doc(paragraph({ ...text, marks: 'bold' })), doc(paragraph({ ...text, marks: [null] })),
    doc(paragraph({ ...text, marks: [{ type: 'link', attrs: { href: '/' } }] })),
    doc(paragraph({ ...text, marks: [{ type: 'italic', attrs: {} }] })),
    doc(paragraph({ ...text, marks: [{ type: 'bold' }, { type: 'bold' }] })),
  ])('rejects unsupported structure: %j', (value) => {
    expect(validateDocument(value)).toBe(false)
  })

  it('rejects excessively nested and oversized node trees', () => {
    let nested: unknown = text
    for (let i = 0; i < 21; i++) nested = paragraph(nested)
    expect(validateDocument(doc(nested))).toBe(false)
    const blocks = Array.from({ length: DOCUMENT_NODE_LIMIT - 1 }, () => ({ type: 'paragraph' }))
    expect(validateDocument(doc(...blocks))).toBe(true)
    expect(validateDocument(doc(...blocks, paragraph()))).toBe(false)
    expect(validateDocument(doc(paragraph(...Array(DOCUMENT_NODE_LIMIT).fill(text))))).toBe(false)
  })

  it('measures serialized UTF-8 bytes rather than JavaScript code units', () => {
    expect(measureBytes('aé界🪶')).toBe(1 + 2 + 3 + 4)
    const value = JSON.stringify(doc(paragraph(text)))
    expect(measureBytes(value)).toBe(Buffer.byteLength(value, 'utf8'))
    expect(measureBytes(value)).toBeGreaterThan(value.length)
  })
})

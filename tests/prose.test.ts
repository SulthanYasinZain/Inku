import { getSchema } from '@tiptap/core'
import { expect, it } from 'vitest'
import { DEFAULT_DOC, validateDocument } from '../shared/document'
import { proseExtensions } from '../src/editor/prose'

it('keeps the real Tiptap schema in sync with the prose allowlist', () => {
  const schema = getSchema(proseExtensions)
  expect(Object.keys(schema.nodes).sort()).toEqual(['doc', 'hardBreak', 'heading', 'paragraph', 'text'])
  expect(Object.keys(schema.marks).sort()).toEqual(['bold', 'italic', 'strike', 'underline'])
  const marks = Object.values(schema.marks).map((mark) => mark.create())
  const sample = schema.topNodeType.createChecked(null, [
    schema.nodes.heading.createChecked({ level: 3 }, schema.text('Pagi', marks)),
    schema.nodes.paragraph.createChecked(null, [
      schema.text('Hai', marks), schema.nodes.hardBreak.create(null, null, marks), schema.text('Dunia'),
    ]),
  ])
  expect(validateDocument(sample.toJSON())).toBe(true)
  expect(schema.nodeFromJSON(DEFAULT_DOC).toJSON()).toEqual(DEFAULT_DOC)
})

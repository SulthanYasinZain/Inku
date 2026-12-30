import { describe, expect, it } from 'vitest'
import { DEFAULT_DOC } from '../shared/document'
import {
  buildStoryExportBlob, STORY_EXPORT_MIME, storyFileName, type StoryExportBook,
} from '../src/editor/exportFormats'
import { crc32, createStoredZip } from '../src/editor/zip'

type ParsedEntry = {
  name: string
  flags: number
  crc: number
  data: Uint8Array
  localOffset: number
  localExtra: number
}

function parseZip(bytes: Uint8Array): ParsedEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = bytes.length - 22
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--
  expect(eocd).toBeGreaterThanOrEqual(0)
  expect(view.getUint16(eocd + 4, true)).toBe(0)
  expect(view.getUint16(eocd + 6, true)).toBe(0)
  expect(view.getUint16(eocd + 8, true)).toBe(view.getUint16(eocd + 10, true))
  expect(view.getUint16(eocd + 20, true)).toBe(0)
  const count = view.getUint16(eocd + 10, true)
  const centralSize = view.getUint32(eocd + 12, true)
  const centralOffset = view.getUint32(eocd + 16, true)
  expect(centralOffset + centralSize).toBe(eocd)
  const entries: ParsedEntry[] = []
  const decoder = new TextDecoder()
  let cursor = centralOffset
  for (let index = 0; index < count; index++) {
    expect(view.getUint32(cursor, true)).toBe(0x02014b50)
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const crc = view.getUint32(cursor + 16, true)
    const compressed = view.getUint32(cursor + 20, true)
    const uncompressed = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    expect(method).toBe(0)
    expect(compressed).toBe(uncompressed)
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50)
    expect(view.getUint16(localOffset + 6, true)).toBe(flags)
    expect(view.getUint16(localOffset + 8, true)).toBe(0)
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    expect(decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength))).toBe(name)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const data = bytes.slice(dataStart, dataStart + compressed)
    expect(view.getUint32(localOffset + 14, true)).toBe(crc)
    expect(view.getUint32(localOffset + 18, true)).toBe(compressed)
    expect(view.getUint32(localOffset + 22, true)).toBe(uncompressed)
    expect(crc32(data)).toBe(crc)
    entries.push({ name, flags, crc, data, localOffset, localExtra: localExtraLength })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  expect(cursor).toBe(eocd)
  for (let index = 1; index < entries.length; index++) {
    expect(entries[index].localOffset).toBeGreaterThan(entries[index - 1].localOffset)
  }
  return entries
}

function text(entry: ParsedEntry | undefined) {
  expect(entry).toBeDefined()
  return new TextDecoder().decode(entry!.data)
}

function mapEntries(entries: ParsedEntry[]) {
  return new Map(entries.map((entry) => [entry.name, entry]))
}

const cleanedSpecial = `bad${'\uFFFD'.repeat(3)}ok😀`

const book: StoryExportBook = {
  id: 'story-1',
  title: 'Laut & <海> "kutip"',
  volumes: [
    {
      title: 'Bagian <Awal>',
      chapters: [
        {
          title: 'Bab <1> & satu',
          content: {
            type: 'doc',
            content: [
              { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Kembali & pergi' }] },
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Catatan & lanjut' }] },
              { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Sub judul' }] },
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Écho <b>' },
                  { type: 'hardBreak' },
                  { type: 'text', text: '東京 "kutip"', marks: [{ type: 'bold' }, { type: 'italic' }] },
                  { type: 'text', text: ' bawah', marks: [{ type: 'underline' }] },
                  { type: 'text', text: ' coret', marks: [{ type: 'strike' }] },
                  { type: 'text', text: `bad\u0000\u0007\uD800ok😀` },
                ],
              },
              { type: 'paragraph' },
            ],
          },
        },
        { title: 'Bab Dua', content: DEFAULT_DOC },
      ],
    },
    { title: 'Jilid kosong', chapters: [] },
  ],
}

const now = new Date('2026-01-02T03:04:05.678Z')

describe('stored ZIP writer', () => {
  it('computes CRC-32 and writes deterministic stored archives', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    const entries = [
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'dir/é.txt', data: new Uint8Array([0, 1, 2, 255]) },
    ]
    const first = createStoredZip(entries, now)
    const second = createStoredZip(entries, now)
    expect(Array.from(first)).toEqual(Array.from(second))
    const parsed = parseZip(first)
    expect(parsed.map((entry) => entry.name)).toEqual(['mimetype', 'dir/é.txt'])
    expect(parsed[0].flags).toBe(0)
    expect(parsed[1].flags & 0x0800).toBe(0x0800)
    expect(Array.from(parsed[1].data)).toEqual([0, 1, 2, 255])
  })

  it('rejects invalid entry names', () => {
    expect(() => createStoredZip([{ name: '', data: '' }])).toThrow(/entry name/)
    expect(() => createStoredZip([{ name: 'bad\u0000', data: '' }])).toThrow(/entry name/)
    expect(() => createStoredZip([{ name: 'a'.repeat(0x10000), data: '' }])).toThrow(/entry name/)
  })
})

describe('expanded story export formats', () => {
  it('builds a valid EPUB 3 package with headings, emphasis, breaks, Unicode, and empty volumes', async () => {
    const blob = buildStoryExportBlob(book, 'epub', now)
    expect(blob.type).toBe(STORY_EXPORT_MIME.epub)
    expect(blob.type).toBe('application/epub+zip')
    const entries = parseZip(new Uint8Array(await blob.arrayBuffer()))
    expect(entries.map((entry) => entry.name)).toEqual([
      'mimetype',
      'META-INF/container.xml',
      'OEBPS/content.opf',
      'OEBPS/nav.xhtml',
      'OEBPS/styles/book.css',
      'OEBPS/text/title.xhtml',
      'OEBPS/text/volume-1.xhtml',
      'OEBPS/text/chapter-1.xhtml',
      'OEBPS/text/chapter-2.xhtml',
      'OEBPS/text/volume-2.xhtml',
    ])
    expect(entries[0].localOffset).toBe(0)
    expect(entries[0].flags).toBe(0)
    expect(entries[0].localExtra).toBe(0)
    expect(text(entries[0])).toBe('application/epub+zip')

    const files = mapEntries(entries)
    expect(text(files.get('META-INF/container.xml'))).toContain('full-path="OEBPS/content.opf"')
    const opf = text(files.get('OEBPS/content.opf'))
    expect(opf).toContain('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id"')
    expect(opf).toContain('<dc:title>Laut &amp; &lt;海&gt; &quot;kutip&quot;</dc:title>')
    expect(opf).toContain('<dc:language>und</dc:language>')
    expect(opf).toContain('<meta property="dcterms:modified">2026-01-02T03:04:05Z</meta>')
    expect(opf).toContain('properties="nav"')
    expect(opf.indexOf('idref="title"')).toBeLessThan(opf.indexOf('idref="volume-1"'))
    expect(opf.indexOf('idref="volume-1"')).toBeLessThan(opf.indexOf('idref="chapter-1"'))
    expect(opf.indexOf('idref="chapter-2"')).toBeLessThan(opf.indexOf('idref="volume-2"'))

    const nav = text(files.get('OEBPS/nav.xhtml'))
    expect(nav).toContain('epub:type="toc"')
    expect(nav).toContain('<a href="text/title.xhtml">Laut &amp; &lt;海&gt; &quot;kutip&quot;</a>')
    expect(nav).toContain('<a href="text/volume-1.xhtml">Bagian &lt;Awal&gt;</a>')
    expect(nav).toContain('<a href="text/chapter-2.xhtml">Bab Dua</a>')
    expect(nav).toMatch(/<li><a href="text\/volume-2\.xhtml">Jilid kosong<\/a><\/li>/)

    const chapter = text(files.get('OEBPS/text/chapter-1.xhtml'))
    expect(chapter).toContain('<h1>Bab &lt;1&gt; &amp; satu</h1>')
    expect(chapter).toContain('<h2>Kembali &amp; pergi</h2>')
    expect(chapter).toContain('<h3>Catatan &amp; lanjut</h3>')
    expect(chapter).toContain('<h4>Sub judul</h4>')
    expect(chapter).toContain(
      `<p>Écho &lt;b&gt;<br/><strong><em>東京 &quot;kutip&quot;</em></strong><u> bawah</u><s> coret</s>${cleanedSpecial}</p>`,
    )
    expect(chapter).toContain('<p></p>')
    expect(chapter).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)

    expect(text(files.get('OEBPS/text/volume-2.xhtml'))).toContain('<h1>Jilid kosong</h1>')
    expect(text(files.get('OEBPS/styles/book.css'))).toContain('font-family: serif')
  })

  it('builds a DOCX package with styles, emphasis, hard breaks, Unicode, and metadata', async () => {
    const blob = buildStoryExportBlob(book, 'docx', now)
    expect(blob.type).toBe(STORY_EXPORT_MIME.docx)
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    const entries = parseZip(new Uint8Array(await blob.arrayBuffer()))
    expect(entries.map((entry) => entry.name)).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'word/document.xml',
      'word/styles.xml',
      'word/_rels/document.xml.rels',
      'docProps/core.xml',
      'docProps/app.xml',
    ])
    const files = mapEntries(entries)
    const document = text(files.get('word/document.xml'))
    expect(document).toContain('<w:pStyle w:val="Title"/>')
    expect(document).toContain('<w:t xml:space="preserve">Laut &amp; &lt;海&gt; &quot;kutip&quot;</w:t>')
    expect(document).toContain('<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">Bagian &lt;Awal&gt;</w:t></w:r>')
    expect(document).toContain('<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">Bab &lt;1&gt; &amp; satu</w:t></w:r>')
    expect(document).toContain('<w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">Kembali &amp; pergi</w:t></w:r>')
    expect(document).toContain('<w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t xml:space="preserve">Catatan &amp; lanjut</w:t></w:r>')
    expect(document).toContain('<w:pStyle w:val="Heading4"/></w:pPr><w:r><w:t xml:space="preserve">Sub judul</w:t></w:r>')
    expect(document).toContain('<w:r><w:t xml:space="preserve">Écho &lt;b&gt;</w:t></w:r><w:r><w:br/></w:r>')
    expect(document).toContain('<w:r><w:rPr><w:b/><w:bCs/><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">東京 &quot;kutip&quot;</w:t></w:r>')
    expect(document).toContain('<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve"> bawah</w:t></w:r>')
    expect(document).toContain('<w:r><w:rPr><w:strike/></w:rPr><w:t xml:space="preserve"> coret</w:t></w:r>')
    expect(document).toContain(`<w:t xml:space="preserve">${cleanedSpecial}</w:t>`)
    expect(document).toContain('<w:t xml:space="preserve">Jilid kosong</w:t>')
    expect(document).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)

    const styles = text(files.get('word/styles.xml'))
    expect(styles).toContain('w:styleId="Normal"')
    expect(styles).toContain('w:styleId="Title"')
    for (const level of [1, 2, 3, 4]) expect(styles).toContain(`w:styleId="Heading${level}"`)
    expect(styles).toContain('w:ascii="Georgia"')
    expect(text(files.get('[Content_Types].xml'))).toContain('wordprocessingml.document.main+xml')
    expect(text(files.get('_rels/.rels'))).toContain('Target="word/document.xml"')
    expect(text(files.get('word/_rels/document.xml.rels'))).toContain('Target="styles.xml"')
    const core = text(files.get('docProps/core.xml'))
    expect(core).toContain('<dc:title>Laut &amp; &lt;海&gt; &quot;kutip&quot;</dc:title>')
    expect(core).toContain('<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-02T03:04:05Z</dcterms:created>')
    expect(text(files.get('docProps/app.xml'))).toContain('<Application>Inku</Application>')
  })

  it('keeps plain text export content intact', async () => {
    const blob = buildStoryExportBlob(book, 'txt', now)
    expect(blob.type).toBe(STORY_EXPORT_MIME.txt)
    const content = await blob.text()
    expect(content).toContain('Laut & <海> "kutip"')
    expect(content).toContain('Bab <1> & satu\n\nKembali & pergi')
    expect(content).toContain('Jilid kosong')
  })

  it('uses format-aware portable filenames', () => {
    expect(storyFileName('Pulang / 海', 'epub')).toBe('Pulang - 海.epub')
    expect(storyFileName('Con.notes', 'docx')).toBe('_Con.notes.docx')
    expect(storyFileName('.. . ', 'txt')).toBe('Inku.txt')
  })

})

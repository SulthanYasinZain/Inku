import type { ProseDocument } from '../../shared/document'
import { plainText, portableFileName, TEXT_MIME } from './recoveryCopy'
import { createStoredZip, type StoredZipEntry } from './zip'

export const STORY_EXPORT_FORMATS = ['txt', 'epub', 'docx'] as const
export type StoryExportFormat = (typeof STORY_EXPORT_FORMATS)[number]

export const STORY_EXPORT_MIME: Record<StoryExportFormat, string> = {
  txt: TEXT_MIME,
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

export type StoryExportBook = {
  id: string
  title: string
  volumes: {
    title: string
    chapters: { title: string; content: ProseDocument }[]
  }[]
}

export function storyFileName(title: string, format: StoryExportFormat) {
  return portableFileName(title, format)
}

type ProseBlock = ProseDocument['content'][number]
type ProseInline = NonNullable<ProseBlock['content']>[number]

function safeXml(value: string) {
  let result = ''
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += value.slice(index, index + 2)
        index++
      } else result += '\ufffd'
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) result += '\ufffd'
    else if (code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd)) result += value[index]
    else result += '\ufffd'
  }
  return result
}

function xml(value: string) {
  return safeXml(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]!))
}

function xmlWithBreaks(value: string) {
  return value.replace(/\r\n?/g, '\n').split('\n').map(xml).join('<br/>')
}

function timestamp(now: Date) {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function buildTxt(book: StoryExportBook) {
  const parts = [`${book.title}\n`]
  for (const volume of book.volumes) {
    parts.push(`\n${volume.title}\n`)
    for (const chapter of volume.chapters) parts.push('\n', plainText(chapter.title, chapter.content))
  }
  return new Blob(parts, { type: STORY_EXPORT_MIME.txt })
}

function xhtmlMarks(inline: ProseInline) {
  let content = 'text' in inline ? xmlWithBreaks(inline.text) : '<br/>'
  if (!('marks' in inline) || !inline.marks) return content
  const marks = new Set(inline.marks.map((mark) => mark.type))
  if (marks.has('strike')) content = `<s>${content}</s>`
  if (marks.has('underline')) content = `<u>${content}</u>`
  if (marks.has('italic')) content = `<em>${content}</em>`
  if (marks.has('bold')) content = `<strong>${content}</strong>`
  return content
}

function xhtmlInlines(inlines: readonly ProseInline[] = []) {
  return inlines.map(xhtmlMarks).join('')
}

function xhtmlBlock(block: ProseBlock) {
  if (block.type === 'heading') {
    const level = block.attrs.level + 1
    return `      <h${level}>${xhtmlInlines(block.content)}</h${level}>`
  }
  return `      <p>${xhtmlInlines(block.content)}</p>`
}

function xhtmlPage(title: string, body: string[]) {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="und" lang="und" dir="auto">',
    '<head>',
    '  <meta charset="utf-8"/>',
    `  <title>${xml(title)}</title>`,
    '  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>',
    '</head>',
    '<body>',
    ...body,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

function buildEpub(book: StoryExportBook, now: Date) {
  const modified = timestamp(now)
  const titleFile = { id: 'title', href: 'text/title.xhtml' }
  const navFile = { id: 'nav', href: 'nav.xhtml' }
  const cssFile = { id: 'book-css', href: 'styles/book.css' }
  let chapterNumber = 0
  const volumes = book.volumes.map((volume, volumeIndex) => {
    const number = volumeIndex + 1
    const chapters = volume.chapters.map((chapter) => {
      chapterNumber += 1
      return {
        id: `chapter-${chapterNumber}`,
        href: `text/chapter-${chapterNumber}.xhtml`,
        title: chapter.title,
        content: chapter.content,
      }
    })
    return {
      id: `volume-${number}`,
      href: `text/volume-${number}.xhtml`,
      title: volume.title,
      chapters,
    }
  })
  const chapterCount = chapterNumber
  const navItems = [
    `          <li><a href="${titleFile.href}">${xml(book.title)}</a></li>`,
    ...volumes.map((volume) => {
      const nested = volume.chapters.length
        ? `\n            <ol>\n${volume.chapters.map((chapter) =>
            `              <li><a href="${chapter.href}">${xml(chapter.title)}</a></li>`).join('\n')}\n            </ol>\n          `
        : ''
      return `          <li><a href="${volume.href}">${xml(volume.title)}</a>${nested}</li>`
    }),
  ].join('\n')
  const manifest = [
    `    <item id="${titleFile.id}" href="${titleFile.href}" media-type="application/xhtml+xml"/>`,
    `    <item id="${navFile.id}" href="${navFile.href}" media-type="application/xhtml+xml" properties="nav"/>`,
    `    <item id="${cssFile.id}" href="${cssFile.href}" media-type="text/css"/>`,
    ...volumes.flatMap((volume) => [
      `    <item id="${volume.id}" href="${volume.href}" media-type="application/xhtml+xml"/>`,
      ...volume.chapters.map((chapter) =>
        `    <item id="${chapter.id}" href="${chapter.href}" media-type="application/xhtml+xml"/>`),
    ]),
  ].join('\n')
  const spine = [
    `    <itemref idref="${titleFile.id}"/>`,
    ...volumes.flatMap((volume) => [
      `    <itemref idref="${volume.id}"/>`,
      ...volume.chapters.map((chapter) => `    <itemref idref="${chapter.id}"/>`),
    ]),
  ].join('\n')
  const nav = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="und" lang="und" dir="auto">',
    '<head>',
    '  <meta charset="utf-8"/>',
    `  <title>${xml(book.title)}</title>`,
    '  <link rel="stylesheet" type="text/css" href="styles/book.css"/>',
    '</head>',
    '<body>',
    '  <nav epub:type="toc" id="toc">',
    `    <h1>${xml(book.title)}</h1>`,
    '    <ol>',
    navItems,
    '    </ol>',
    '  </nav>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
  const opf = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="und">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="pub-id">urn:inku:story:${encodeURIComponent(book.id)}</dc:identifier>`,
    `    <dc:title>${xml(book.title)}</dc:title>`,
    '    <dc:language>und</dc:language>',
    `    <meta property="dcterms:modified">${modified}</meta>`,
    '  </metadata>',
    '  <manifest>',
    manifest,
    '  </manifest>',
    '  <spine>',
    spine,
    '  </spine>',
    '</package>',
    '',
  ].join('\n')
  const container = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
    '  <rootfiles>',
    '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>',
    '  </rootfiles>',
    '</container>',
    '',
  ].join('\n')
  const css = [
    'body { margin: 5%; font-family: serif; line-height: 1.6; }',
    'h1 { font-size: 1.6em; margin: 0 0 1.2em; text-align: center; }',
    'h2, h3, h4 { margin: 1.8em 0 0.8em; line-height: 1.3; }',
    'p { margin: 0 0 1em; }',
    'nav ol { list-style: none; padding-left: 1.2em; }',
    '',
  ].join('\n')
  const entries: StoredZipEntry[] = [
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/styles/book.css', data: css },
    {
      name: `OEBPS/${titleFile.href}`,
      data: xhtmlPage(book.title, [`    <h1 class="book-title">${xml(book.title)}</h1>`]),
    },
    ...volumes.flatMap((volume) => [
      {
        name: `OEBPS/${volume.href}`,
        data: xhtmlPage(volume.title, [`    <h1>${xml(volume.title)}</h1>`]),
      },
      ...volume.chapters.map((chapter) => ({
        name: `OEBPS/${chapter.href}`,
        data: xhtmlPage(chapter.title, [
          `    <h1>${xml(chapter.title)}</h1>`,
          ...chapter.content.content.map(xhtmlBlock),
        ]),
      })),
    ]),
  ]
  if (chapterCount !== entries.filter((entry) => entry.name.includes('/chapter-')).length) throw new Error('Invalid chapter count')
  return new Blob([createStoredZip(entries, now)], { type: STORY_EXPORT_MIME.epub })
}

function docxRun(inline: ProseInline) {
  if (inline.type === 'hardBreak') return '<w:r><w:br/></w:r>'
  const marks = new Set(inline.marks?.map((mark) => mark.type) ?? [])
  const properties = [
    marks.has('bold') ? '<w:b/><w:bCs/>' : '',
    marks.has('italic') ? '<w:i/><w:iCs/>' : '',
    marks.has('strike') ? '<w:strike/>' : '',
    marks.has('underline') ? '<w:u w:val="single"/>' : '',
  ].join('')
  const rPr = properties ? `<w:rPr>${properties}</w:rPr>` : ''
  const lines = inline.text.replace(/\r\n?/g, '\n').split('\n')
  return lines.map((line, index) =>
    `${index ? '<w:r><w:br/></w:r>' : ''}<w:r>${rPr}<w:t xml:space="preserve">${xml(line)}</w:t></w:r>`).join('')
}

function docxParagraph(style: string | undefined, inlines: readonly ProseInline[] = []) {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
  return `<w:p>${pPr}${inlines.map(docxRun).join('')}</w:p>`
}

function buildDocx(book: StoryExportBook, now: Date) {
  const modified = timestamp(now)
  const body = [docxParagraph('Title', [{ type: 'text', text: book.title }])]
  for (const volume of book.volumes) {
    body.push(docxParagraph('Heading1', [{ type: 'text', text: volume.title }]))
    for (const chapter of volume.chapters) {
      body.push(docxParagraph('Heading1', [{ type: 'text', text: chapter.title }]))
      for (const block of chapter.content.content) {
        if (block.type === 'heading') body.push(docxParagraph(`Heading${block.attrs.level + 1}`, block.content))
        else body.push(docxParagraph(undefined, block.content))
      }
    }
  }
  const document = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:body>',
    ...body.map((paragraph) => `    ${paragraph}`),
    '    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>',
    '  </w:body>',
    '</w:document>',
    '',
  ].join('\n')
  const styles = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:docDefaults>',
    '    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>',
    '    <w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '  </w:docDefaults>',
    '  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:before="2400" w:after="480"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:pageBreakBefore/><w:spacing w:before="0" w:after="360"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="160"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="140"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>',
    '</w:styles>',
    '',
  ].join('\n')
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>',
    '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    '  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    '</Types>',
    '',
  ].join('\n')
  const rootRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    '  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
    '</Relationships>',
    '',
  ].join('\n')
  const documentRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '</Relationships>',
    '',
  ].join('\n')
  const core = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `  <dc:title>${xml(book.title)}</dc:title>`,
    '  <dc:creator>Inku</dc:creator>',
    '  <cp:lastModifiedBy>Inku</cp:lastModifiedBy>',
    `  <dcterms:created xsi:type="dcterms:W3CDTF">${modified}</dcterms:created>`,
    `  <dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified>`,
    '</cp:coreProperties>',
    '',
  ].join('\n')
  const app = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
    '  <Application>Inku</Application>',
    '</Properties>',
    '',
  ].join('\n')
  const entries: StoredZipEntry[] = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/_rels/document.xml.rels', data: documentRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
  ]
  return new Blob([createStoredZip(entries, now)], { type: STORY_EXPORT_MIME.docx })
}

export function buildStoryExportBlob(book: StoryExportBook, format: StoryExportFormat, now = new Date()) {
  if (format === 'epub') return buildEpub(book, now)
  if (format === 'docx') return buildDocx(book, now)
  return buildTxt(book)
}

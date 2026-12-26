import { expect, it } from 'vitest'
import { readDocx } from '../server/docx-read.ts'
import { writeDocx } from '../server/docx-write.ts'
import { Package } from '../server/docx-xml.ts'
import { Paper } from '../server/document.ts'
import { blank } from '../server/template.ts'
import { checkValues } from '../server/values.ts'
import { labels } from '../shared/look.ts'
import { PLACES, placeOf, setPlace, spots } from '../shared/image.ts'
import { setSpace } from '../shared/para.ts'
import { schema } from '../shared/schema.ts'
import { bordersOf, cellCss, evenColumns, setStand, standOf } from '../shared/table.ts'
import { readable, walk } from '../shared/text.ts'
import type { Snapshot } from '../shared/types.ts'
import { docx, p, picture, PNG, toc } from './docx-files.ts'

const empty = schema().nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph' }] })
/** Everything these tests read or write must also be allowed when someone types next to it. */
const open = async (data: Buffer) => {
  const o = await readDocx(await Package.open(data))
  for (const n of [o.snapshot.body, o.snapshot.header, o.snapshot.footer]) if (n) checkValues(schema().nodeFromJSON(n), empty)
  return o
}
const text = async (data: Buffer, path = 'word/document.xml') => (await Package.open(data)).text(path)
/** Opens a file, changes it and gives back what was written. */
async function edit(data: Buffer, change: (paper: Paper, snap: Snapshot) => void, media: (n: string) => Buffer | undefined = () => undefined) {
  const { snapshot, look } = await open(data)
  change(new Paper(snapshot, look), snapshot)
  checkValues(schema().nodeFromJSON(snapshot.body), empty)
  const out = await writeDocx(data, snapshot, media)
  return { out, xml: await text(out), again: await open(out) }
}
const find = (s: Snapshot, words: string) => [...walk(s.body)].find(b => b.node.type === 'paragraph' && readable(b.node).includes(words))!.node
const field = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'

it('gives the same file back when nothing changed', async () => {
  const file = await docx(p('One') + toc + picture + field + p('Two'), { header: p('Top') })
  const { snapshot } = await open(file)
  const out = await writeDocx(file, JSON.parse(JSON.stringify(snapshot)), () => undefined)
  for (const path of ['word/document.xml', 'word/header1.xml', 'word/styles.xml']) expect(await text(out, path)).toBe(await text(file, path))
})
it('writes only the block that changed', async () => {
  const odd = '<w:p w:rsidR="00AB12CD"><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="FF0000"/></w:pBdr></w:pPr><w:r><w:t>Untouched</w:t></w:r></w:p>'
  const { xml } = await edit(await docx(odd + p('Pay in 10 days') + toc), x => x.replace('10', '15'))
  expect(xml).toContain(odd)
  expect(xml).toContain(toc)
  expect(xml).toContain('Pay in 15 days')
  expect(xml).toMatch(/<\/w:p><w:sdt>[\s\S]*<w:sectPr w:rsidR="00000001">/)
})
it('keeps the properties it does not know of a text that changed', async () => {
  const { xml } = await edit(await docx(p('Rate of 3%', '<w:keepNext/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:jc w:val="both"/>', '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:b/><w:spacing w:val="20"/><w:color w:val="1F3864" w:themeColor="accent1"/><w:lang w:val="pt-BR"/>')), x => x.replace('3%', '4%'))
  expect(xml).toContain('<w:pPr><w:keepNext/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:jc w:val="both"/></w:pPr>')
  expect(xml).toContain('<w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:b/><w:bCs/><w:color w:val="1F3864" w:themeColor="accent1"/><w:spacing w:val="20"/><w:lang w:val="pt-BR"/></w:rPr>')
  expect(xml).toContain('Rate of 4%')
})
it('finds words that Word cut in several runs', async () => {
  const { xml, again } = await edit(await docx('<w:p><w:r><w:t xml:space="preserve">The Cont</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t>ractor</w:t></w:r><w:r><w:t xml:space="preserve"> pays</w:t></w:r></w:p>'), x => { expect(x.replace('Contractor', 'Supplier')).toBe(1) })
  expect(readable(again.snapshot.body)).toBe('The Supplier pays')
  expect(xml).toContain('The Supplier')
})
it('keeps links, notes, tracked changes and fields around an edit', async () => {
  const line = '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r><w:hyperlink r:id="rId3"><w:r><w:t>the page</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="2"/></w:r><w:ins w:id="7" w:author="Ana" w:date="2026-01-02T00:00:00Z"><w:r><w:t xml:space="preserve"> new</w:t></w:r></w:ins><w:del w:id="8" w:author="Ana"><w:r><w:delText>old</w:delText></w:r></w:del><w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>'
  const { xml, again } = await edit(await docx(line), x => x.replace('See', 'Read'))
  for (const s of ['<w:hyperlink r:id="rId3"', '<w:footnoteReference w:id="2"/>', '<w:ins w:id="7" w:author="Ana" w:date="2026-01-02T00:00:00Z">', '<w:del w:id="8" w:author="Ana"><w:r><w:delText>old</w:delText></w:r></w:del>']) expect(xml).toContain(s)
  expect(find(again.snapshot, 'Read').content!.find(n => n.marks?.some(m => m.type === 'link'))).toMatchObject({ text: 'the page', marks: [{ attrs: { href: 'https://example.com/a?b=1&c=2' } }] })
})
it('drops the other end of a field or bookmark that lost one', async () => {
  const start = '<w:p><w:bookmarkStart w:id="1" w:name="a"/><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>TOC</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>First</w:t></w:r></w:p>'
  const end = '<w:p><w:r><w:t>Last</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:bookmarkEnd w:id="1"/></w:p>'
  const { xml } = await edit(await docx(start + p('Middle') + end), (x, s) => x.remove([find(s, 'Last').attrs!.id]))
  expect(xml).not.toMatch(/fldChar|instrText|bookmark/)
  expect(xml).toContain('First')
})
it('reads and writes tables with merged cells', async () => {
  const cell = (t: string, pr = '') => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${t ? p(t) : '<w:p/>'}</w:tc>`
  const table = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell('Both', '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${cell('Down', '<w:vMerge w:val="restart"/>')}${cell('A')}</w:tr><w:tr>${cell('', '<w:vMerge/>')}${cell('B')}</w:tr></w:tbl>`
  const { xml, again } = await edit(await docx(table + p('x')), x => x.replace('B', 'C', undefined))
  expect(xml.match(/<w:tc>/g)).toHaveLength(5)
  expect(xml).toMatch(/<w:vMerge w:val="restart"\/>[\s\S]*<w:vMerge\/>/)
  expect(again.snapshot.body.content![0]).toMatchObject({ type: 'table', content: [{ content: [{ attrs: { colspan: 2 } }] }, { content: [{ attrs: { rowspan: 2 } }, {}] }, { content: [{}] }] })
  expect(readable(again.snapshot.body)).toContain('Down\tA\nC')
})
it('locks a table that is not a plain grid, and keeps it', async () => {
  const table = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:p><w:r><w:t>Odd</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  const { xml, again } = await edit(await docx(table + p('Hi')), x => x.replace('Hi', 'Ho'))
  expect(xml).toContain(table)
  expect(again.snapshot.body.content![0]).toMatchObject({ type: 'locked', attrs: { text: 'Odd' } })
})
it('shows pictures, changes their size and adds new ones', async () => {
  const file = await docx(picture)
  const name = `${'a'.repeat(64)}.png`
  const { xml, out, again } = await edit(file, (_, s) => {
    const image = s.body.content![0].content![0]
    expect(image).toMatchObject({ type: 'image', attrs: { media: 'word/media/image1.png', width: 100, height: 50, alt: 'The logo' } })
    image.attrs!.width = 200; image.attrs!.height = 100
    s.body.content!.push({ type: 'paragraph', attrs: { id: 'x1' }, content: [{ type: 'image', attrs: { media: name, width: 10, height: 10, alt: 'Dot <1>' } }] })
  }, () => PNG)
  expect(xml).toContain('<wp:extent cx="1905000" cy="952500"/>')
  expect(xml).toContain('name="Logo" descr="The logo"')
  expect(await (await Package.open(out)).data(`word/media/${name}`)).toEqual(PNG)
  expect(again.snapshot.body.content![1].content![0]).toMatchObject({ type: 'image', attrs: { width: 10, alt: 'Dot <1>' } })
})
it('counts the lists of the file and adds its own', async () => {
  const level = (i: number, text: string) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${text}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>`
  const numbering = `<w:abstractNum w:abstractNumId="4">${level(0, 'Cláusula %1')}${level(1, '%1.%2')}</w:abstractNum><w:num w:numId="3"><w:abstractNumId w:val="4"/></w:num>`
  const item = (t: string, l = 0) => p(t, `<w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="3"/></w:numPr>`)
  const { out, again } = await edit(await docx(item('Object') + item('Scope', 1) + item('Price') + p('End'), { numbering }), (x, s) => {
    expect(x.insert({ after: find(s, 'Price').attrs!.id }, [{ text: 'Term', list: 'number' }])).toHaveLength(1)
    x.insert({ end: 'body' }, [{ text: 'a', list: 'bullet' }, { text: 'b', list: 'bullet', level: 1 }, { text: 'c', list: 'number', restart: true }])
  })
  expect([...labels(again.snapshot.body, again.look).values()].map(l => l.label)).toEqual(['Cláusula 1', '1.1', 'Cláusula 2', 'Cláusula 3', '•', '◦', '1.'])
  // Definitions come before the lists that use them, or Word refuses the file.
  expect((await text(out, 'word/numbering.xml')).replace(/<w:lvl[\s\S]*?<\/w:lvl>/g, '')).toMatch(/^[^]*(<w:abstractNum [^]*?<\/w:abstractNum>)+(<w:num [^]*?<\/w:num>)+<\/w:numbering>$/)
})
it('finds styles by their name in other languages, and brings those the file lacks', async () => {
  const { xml, out, again } = await edit(await docx(p('Body')), x => { x.insert({ start: 'body' }, [{ text: 'T', style: 'title' }, { text: 'H', style: 'heading 1' }]) })
  expect(xml).toContain('<w:pStyle w:val="Ttulo1"/>')
  expect(await text(out, 'word/styles.xml')).toMatch(/w:styleId="Title"><w:name w:val="title"\/><w:basedOn w:val="Normal"\/>/)
  expect(again.look.styles.filter(s => s.name === 'title')).toHaveLength(1)
})
it('makes a header where there was none', async () => {
  const { xml, again, out } = await edit(await blank(), x => { x.insert({ end: 'header' }, [{ text: 'ACME', align: 'center' }]) })
  expect(xml).toMatch(/<w:sectPr><w:headerReference w:type="default" r:id="ink1"\/>/)
  expect(readable(again.snapshot.header!)).toBe('ACME')
  expect(await text(out, '[Content_Types].xml')).toContain('PartName="/word/ink-header.xml"')
})
it('keeps the end of a section when its paragraph goes', async () => {
  const { xml } = await edit(await docx(p('One') + p('Two', '<w:sectPr><w:pgSz w:w="16838" w:h="11906"/></w:sectPr>') + p('Three')), (x, s) => x.remove([find(s, 'Two').attrs!.id]))
  expect(xml).toMatch(/<w:p><w:pPr><w:sectPr><w:pgSz w:w="16838"/)
})
it('leaves out characters that XML cannot have', async () => {
  const { again } = await edit(await blank(), x => { x.insert({ end: 'body' }, ['a\u0001<b>&"\ud800 😀\tz'].map(text => ({ text }))) })
  expect(readable(again.snapshot.body)).toBe('a<b>&" 😀\tz')
})
it('says why it cannot open a file', async () => {
  await expect(Package.open(Buffer.from('d0cf11e0a1b11ae1', 'hex'))).rejects.toThrow(/password or is an old \.doc/)
  await expect(Package.open(Buffer.from('hello'))).rejects.toThrow('could not be read')
  await expect(open(await docx('').then(async d => { const JSZip = (await import('jszip')).default; const z = await JSZip.loadAsync(d); z.file('word/document.xml', '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>'); return z.generateAsync({ type: 'nodebuffer' }) }))).rejects.toThrow('document type')
})
it('changes space and indents, and keeps what it does not know of them', async () => {
  expect(setSpace('<w:keepNext/><w:spacing w:before="1" w:beforeAutospacing="1" w:after="200"/><w:rPr><w:spacing w:val="20"/></w:rPr>', { line: 1.5, before: 6 })).toBe('<w:keepNext/><w:spacing w:before="120" w:after="200" w:line="360" w:lineRule="auto"/><w:rPr><w:spacing w:val="20"/></w:rPr>')
  expect(setSpace('<w:ind w:start="10" w:hanging="360"/>', { left: 20, first: 35.4 })).toBe('<w:ind w:left="400" w:firstLine="708"/>')
  expect(setSpace('<w:ind w:left="10"/>', { left: null })).toBe('')
})
it('writes clauses, fields, signatures and lines, and reads them back', async () => {
  const { xml, out, again } = await edit(await blank(), x => {
    x.insert({ start: 'body' }, [{ text: 'Objeto', list: 'clause' }, { text: 'Escopo', list: 'clause', level: 1 }, { rule: true }, { signatures: [['Ana'], ['Rui']] }, { text: [{ field: 'page', bold: true }] }, { table: [['a', 'b'], ['c', 'd']] }])
    const id = [...walk(x.snap.body)].filter(b => b.node.type === 'table').at(-1)!.node.attrs!.id
    x.mergeCells(id, 0, 0, 2, 1); x.borders(id, 'outline', '#ff0000')
  })
  expect([...labels(again.snapshot.body, again.look).values()].map(l => l.label)).toEqual(['1.', '1.1.'])
  expect(await text(out, 'word/numbering.xml')).toContain('w:multiLevelType w:val="multilevel"')
  expect(xml).toMatch(/<w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:fldChar w:fldCharType="begin"\/><w:instrText xml:space="preserve"> PAGE <\/w:instrText>/)
  expect(xml).toMatch(/<w:tblW w:w="0" w:type="auto"\/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="FF0000"\/>/)
  const tables = again.snapshot.body.content!.filter(n => n.type === 'table')
  expect(tables.map(t => bordersOf(t.attrs!.tpr, t.attrs!.plain))).toEqual(['none', 'outline'])
  expect(tables[1].content![0].content![0].attrs).toMatchObject({ rowspan: 2, colspan: 1 })
})
it('puts a picture where the person says, and leaves alone the one of the file', async () => {
  const file = await docx(picture + p('End'))
  for (const place of PLACES) {
    const { xml, again } = await edit(file, (_, s) => { s.body.content![0].content![0].attrs!.place = place })
    const attrs = again.snapshot.body.content![0].content![0].attrs!
    expect(attrs).toMatchObject({ place: null, width: 100, height: 50, alt: 'The logo' })
    expect(placeOf(attrs)).toBe(place)
    expect(xml.includes('<wp:anchor')).toBe(place !== 'inline')
  }
  // The order that the format asks for.
  const { xml, out } = await edit(file, (_, s) => { s.body.content![0].content![0].attrs!.place = 'top-right' })
  expect([.../<wp:anchor.*<\/wp:anchor>/s.exec(xml)![0].matchAll(/<(wp:\w+|a:graphic)[ >/]/g)].map(m => m[1]).filter(n => n !== 'wp:align')).toEqual(['wp:anchor', 'wp:simplePos', 'wp:positionH', 'wp:positionV', 'wp:extent', 'wp:wrapSquare', 'wp:docPr', 'a:graphic'])
  const kept = await edit(out, (x, s) => { x.replace('End', 'Fim'); s.body.content![0].content!.push({ type: 'text', text: 'beside' }) })
  expect(kept.xml).toContain(/<wp:anchor.*<\/wp:anchor>/s.exec(xml)![0])
  const back = await edit(out, (_, s) => { s.body.content![0].content![0].attrs!.place = 'inline' })
  expect(back.xml).not.toMatch(/wp:anchor|wrapSquare|position[HV]/)
})
it('does not name a place it does not have', () => {
  const at = (h: string, v: string) => ({ xml: `<wp:anchor>${h}${v}<wp:wrapSquare/></wp:anchor>` })
  expect(placeOf(at('<wp:positionH relativeFrom="page"><wp:posOffset>9</wp:posOffset></wp:positionH>', '<wp:positionV relativeFrom="margin"><wp:align>top</wp:align></wp:positionV>'))).toBeNull()
  expect(placeOf({ place: 'javascript:', xml: '' })).toBe('inline')
  expect(setPlace('<w:pict/>', 'left')).toBe('<w:pict/>')
})
it('draws a corner only where it is the one of the first page', () => {
  const page = { width: 595, height: 842, top: 71, bottom: 71, left: 85, right: 85 }
  const image = (id: string, place: string) => ({ type: 'paragraph', attrs: { id }, content: [{ type: 'image', attrs: { place, xml: '', width: 100, height: 50 } }] })
  const long = { type: 'paragraph', attrs: { id: 'l' }, content: [{ type: 'text', text: 'word '.repeat(2000) }] }
  const there = (...content: any[]) => spots({ type: 'doc', content }, page, true).map(s => s.there)
  expect(there(image('a', 'top-left'), image('b', 'bottom-right'))).toEqual([true, true])
  expect(there(image('a', 'top-left'), image('b', 'top-left'))).toEqual([true, false])
  expect(there(image('a', 'top-left'), image('b', 'bottom-right'), long)).toEqual([true, false])
  expect(there(long, image('a', 'top-left'))).toEqual([false])
  expect(there({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [image('a', 'top-left')] }] }] })).toEqual([false])
  expect(there(image('a', 'left'))).toEqual([false])
})
it('aligns the text of a cell and gives columns the same width', async () => {
  expect(setStand('<w:noWrap/><w:vAlign w:val="bottom"/>', 'center')).toBe('<w:noWrap/><w:vAlign w:val="center"/>')
  expect(setStand('<w:vAlign w:val="bottom"/>', 'top')).toBe('')
  expect(cellCss('<w:vAlign w:val="center"/>')).toBe('vertical-align:middle')
  const cell = (w: number) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${p('a')}</w:tc>`
  const { xml, again } = await edit(await docx(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="4500"/></w:tblGrid><w:tr>${cell(1500)}${cell(4500)}</w:tr></w:tbl>${p('x')}`), (_, s) => {
    const table = s.body.content![0]
    evenColumns(table)
    const first = table.content![0].content![0]
    first.attrs!.cpr = setStand(first.attrs!.cpr ?? '', 'bottom')
  })
  expect(xml).toContain('<w:gridCol w:w="3000"/><w:gridCol w:w="3000"/>')
  expect(standOf(again.snapshot.body.content![0].content![0].content![0].attrs!.cpr)).toBe('bottom')
})

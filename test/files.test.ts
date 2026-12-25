import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readDocx } from '../server/docx-read.ts'
import { writeDocx } from '../server/docx-write.ts'
import { Package } from '../server/docx-xml.ts'
import { toPdf } from '../server/pdf.ts'
import type { Node } from '../shared/types.ts'
import { docx, p, picture } from './docx-files.ts'

/* What files made by Word and by others taught us. */

async function edited(body: string, change: (blocks: Node[]) => void): Promise<string> {
  const file = await docx(body)
  const { snapshot } = await readDocx(await Package.open(file))
  change(snapshot.body.content!)
  const out = await Package.open(await writeDocx(file, snapshot, () => undefined))
  await readDocx(out)
  return out.text('word/document.xml')
}
const add = (n: Node) => { n.content!.push({ type: 'text', text: ' new' }) }

it('writes raised and lowered text the way Word reads it', async () => {
  const xml = await edited(p('2', '', '<w:vertAlign w:val="superscript"/>') + p('3', '', '<w:vertAlign w:val="subscript"/>'), b => b.forEach(add))
  expect(xml.match(/<w:vertAlign[^>]*>/g)).toEqual(['<w:vertAlign w:val="superscript"/>', '<w:vertAlign w:val="subscript"/>'])
})
it('keeps one description in an image, wherever it was', async () => {
  const titled = picture.replace('descr="The logo"', 'descr="The logo" title="A &gt; B"')
  expect(titled).not.toBe(picture)
  expect((await edited(titled, b => add(b[0]))).match(/<wp:docPr .*?\/>/)![0].match(/ descr="[^"]*"/g)).toEqual([' descr="The logo"'])
  expect(await edited(titled, b => { b[0].content!.find(n => n.type === 'image')!.attrs!.alt = 'Cost: $& "x"' })).toContain(' descr="Cost: $&amp; &quot;x&quot;"')
})
it('keeps a bookmark whose number is repeated in the copy of a shape', async () => {
  const mark = (name: string) => `<w:bookmarkStart w:id="1" w:name="${name}"/><w:bookmarkEnd w:id="1"/>`
  const shape = `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Fallback><w:p>${mark('_copy')}</w:p></mc:Fallback></mc:AlternateContent></w:r></w:p>`
  const xml = await edited(`${shape}<w:p>${mark('_Toc1')}<w:r><w:t>Title</w:t></w:r></w:p>${p('x')}`, b => add(b[2]))
  expect(xml.match(/w:name="_\w+"/g)).toEqual(['w:name="_copy"', 'w:name="_Toc1"'])
})
it('does not add a width to the cells of a file that has none', async () => {
  const xml = await edited(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc>${p('A')}</w:tc></w:tr></w:tbl>${p('x')}`, b => add(b[0].content![0].content![0].content![0]))
  expect(xml).not.toContain('w:tcW')
})
it('makes the PDF without fetching what the document points to', async () => {
  // Stands in for LibreOffice: gives back the settings it was started with.
  const dir = mkdtempSync(join(tmpdir(), 'inkpage-soffice-')), before = process.env.INKPAGE_SOFFICE_BIN
  try {
    writeFileSync(join(dir, 'soffice'), '#!/bin/sh\ncp profile/user/registrymodifications.xcu document.pdf\n'); chmodSync(join(dir, 'soffice'), 0o755)
    process.env.INKPAGE_SOFFICE_BIN = join(dir, 'soffice')
    expect((await toPdf(await docx(p('x'))))!.toString()).toMatch(/BlockUntrustedRefererLinks"[^>]*><value>true/)
  } finally { if (before === undefined) delete process.env.INKPAGE_SOFFICE_BIN; else process.env.INKPAGE_SOFFICE_BIN = before; rmSync(dir, { recursive: true, force: true }) }
})
it('takes italic for both kinds of script as one, however it is written', async () => {
  const { snapshot } = await readDocx(await Package.open(await docx(p('a', '', '<w:i w:val="1"/><w:iCs w:val="1"/>') + p('b', '', '<w:i w:val="0"/><w:iCs/>'))))
  const [a, b] = snapshot.body.content!.map(n => n.content![0].marks)
  expect(a).toEqual([{ type: 'italic' }])
  // Off in one and on in the other is something else, and stays as it was.
  expect(b).toMatchObject([{ type: 'run', attrs: { xml: '<w:i w:val="0"/><w:iCs/>' } }])
})

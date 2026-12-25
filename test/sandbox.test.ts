import { expect, it } from 'vitest'
import { readDocx } from '../server/docx-read.ts'
import { Package } from '../server/docx-xml.ts'
import { describe } from '../server/context.ts'
import { runScript } from '../server/sandbox.ts'
import { blank } from '../server/template.ts'
import { readable, walk } from '../shared/text.ts'
import type { Selection } from '../shared/types.ts'
import { docx, p, toc } from './docx-files.ts'

const contract = () => docx(p('CONTRATO', '<w:jc w:val="center"/>', '<w:b/>') + p('CLÁUSULA 1', '', '<w:b/>') + p('O valor é de R$ 1.000,00 e o prazo é de 10 dias.') + toc + p('Assinado por Ana Souza.'), { header: p('Contrato de 10 dias') })
async function run(script: string, file?: Buffer, selection?: Selection, scriptMs?: number) {
  const { snapshot, look } = await readDocx(await Package.open(file ?? await contract()))
  const out = await runScript({ snapshot, look, script, selection, scriptMs }, new AbortController().signal)
  return { ...out, text: readable(out.snapshot.body), nodes: [...walk(out.snapshot.body)].map(b => b.node), before: snapshot }
}

it('replaces words everywhere, header included', async () => {
  const out = await run('log(replace("10 dias", "15 dias"))')
  expect(out.error).toBeNull()
  expect(readable(out.snapshot.header!)).toBe('Contrato de 15 dias')
  expect(out.summary).toEqual(['Rewrote 2 paragraphs'])
  expect(out.report).toMatch(/before {3}p3 \[normal\] O valor[^\n]*10 dias\.\n {2}now {4}p3 \[normal\][^\n]*15 dias/)
  expect(out.report).toContain('<log>\n2\n</log>')
  expect(out.report).toMatch(/<no_longer_in_the_document>\n10\n/)
})
it('makes a new clause look like the others', async () => {
  const out = await run('insert({ after: "p3" }, [{ text: "CLÁUSULA 2", like: "p2" }, "O foro é o de São Paulo."])')
  expect(out.error).toBeNull()
  expect(out.nodes[3]).toMatchObject({ content: [{ text: 'CLÁUSULA 2', marks: [{ type: 'bold' }] }] })
  expect(out.nodes[4].content![0].marks).toBeUndefined()
  expect(out.summary).toEqual(['Added 2 paragraphs'])
})
it('writes a whole draft in an empty document', async () => {
  const out = await run('insert({ end: "body" }, [{ text: "Proposta", style: "title" }, { text: ["Prazo de ", { text: "30 dias", bold: true }, "."] }, { text: "Um", list: "number" }, { text: "Dois", list: "number" }, { table: [["Item", "Preço"], ["Caneta", "10"]], widths: [3, 1] }])', await blank())
  expect(out.error).toBeNull()
  expect(out.snapshot.body.content!.map(n => n.type)).toEqual(['paragraph', 'paragraph', 'paragraph', 'paragraph', 'table'])
  expect(out.report).toMatch(/\[normal, number level 0: 2\.\] Dois/)
  expect(out.snapshot.body.content![1].content![1]).toMatchObject({ text: '30 dias', marks: [{ type: 'bold' }] })
})
it('edits tables', async () => {
  const out = await run(`const [id] = insert({ end: "body" }, { table: [["A", "B"], ["1", "2"]] }); const t = table(id)
    t.insertRow(2, ["3", "4"]); t.set(1, 1, "two"); t.insertColumn(2, ["C", "x", "y"]); t.deleteColumn(0); t.fill(1, 0, "#ffee00"); log(t.get(), t.rows)`)
  expect(out.error).toBeNull()
  expect(out.report).toContain('[["B","C"],["two","x"],["4","y"]] 3')
})
it('moves, removes, formats and looks for blocks', async () => {
  const out = await run('move("p4", { before: "p1" }); remove(["p1", "k1"]); format("p2", { style: "heading 1", align: "center" }); format("p3", { bold: true }, "10 dias"); log(find(/^CL/).map(b => b.id), blocks().length)')
  expect(out.error).toBeNull()
  expect(out.nodes.map(n => n.attrs!.id)).toEqual(['p4', 'p2', 'p3'])
  expect(out.nodes[1].attrs).toMatchObject({ style: 'Ttulo1', align: 'center' })
  expect(out.nodes[2].content!.find(n => n.marks)).toMatchObject({ text: '10 dias' })
  expect(out.report).toContain('["p2"] 3')
})
it('says what is wrong, with the line, and changes nothing', async () => {
  expect((await run('1\nget("zz")')).error).toBe('Error: There is no block "zz". (line 2)')
  expect((await run('setText("k1", "x")')).error).toMatch(/locked/)
  expect((await run('insert({ end: "body" }, { text: "x", style: "Fancy" })')).error).toMatch(/There is no style "Fancy"\. Styles: normal, title/)
  expect((await run('insert({ end: "body" }, { text: "x", color: "red" })')).error).toMatch(/must be a color/)
  expect((await run('insert({ end: "body" }, { text: { text: "x", link: "javascript:alert(1)" } })')).error).toBeTruthy()
})
it('has no way out of the sandbox', async () => {
  const out = await run('log(typeof require, typeof process, typeof fetch, typeof __host, typeof setTimeout)')
  expect(out.report).toContain('undefined undefined undefined undefined undefined')
  expect((await run('while (true);', undefined, undefined, 1000)).error).toMatch(/more than 1 seconds/)
})
it('tells what was changed outside the selection', async () => {
  const out = await run('replace("10 dias", "15 dias"); setText("p2", "CLÁUSULA I")', undefined, { blocks: ['p2'], text: 'CLÁUSULA 1' })
  expect(out.report).toMatch(/<changed_outside_the_selection>\np3 hp1\n/)
})
it('describes the document', async () => {
  const { snapshot, look } = await readDocx(await Package.open(await contract()))
  const text = describe(snapshot, look, { blocks: ['p3'], text: '10 dias' })
  expect(text).toContain('p1 [normal, center, bold] CONTRATO')
  expect(text).toContain('k1 [locked, table of contents] Contents')
  expect(text).toContain('<header>\nhp1 [normal] Contrato de 10 dias\n</header>\n<footer>none yet</footer>')
  expect(text).toContain('<selection blocks="p3">\n10 dias\n</selection>')
  expect(text).not.toContain('empty=')
})

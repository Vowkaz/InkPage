import { getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { expect, it } from 'vitest'
import { readDocx } from '../server/docx-read.ts'
import { Package } from '../server/docx-xml.ts'
import { blank } from '../server/template.ts'
import { extensions } from '../shared/schema.ts'
import type { Node } from '../shared/types.ts'
import { address, afterSplit, clearFormat, countWords, drawChanges, listKind, search, selected, setStyle, shiftLevel, toggleList, uniqueIds } from '../web/src/editing.ts'

const { look } = await readDocx(await Package.open(await blank()))
const schema = getSchema(extensions({ media: p => p, owner: '', look: () => look }))
const p = (id: string, text: string, attrs = {}, marks?: object[]): Node => ({ type: 'paragraph', attrs: { id, ...attrs }, ...(text && { content: [{ type: 'text', text, ...(marks && { marks }) } as Node] }) })
/** A state with everything from `from` to `to` selected. */
function state(nodes: Node[], from = 1, to = from) {
  const s = EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content: nodes }) })
  return s.apply(s.tr.setSelection(TextSelection.create(s.doc, from, to)))
}
const attrs = (s: { doc: { children: readonly { attrs: any }[] } }) => s.doc.children.map(c => c.attrs)

it('starts, joins and ends lists', () => {
  const s = state([p('a', 'One'), p('b', 'Two', { ppr: '<w:ind w:left="720"/><w:keepNext/>' }), p('c', 'Three')], 1, 9)
  const on = s.apply(toggleList(s, s.tr, look, 'number'))
  const [a, b, c] = attrs(on)
  expect(a.num).toMatch(/^number:/); expect(b).toMatchObject({ num: a.num, ppr: '<w:keepNext/>' }); expect(c.num).toBeNull()
  const third = on.apply(on.tr.setSelection(TextSelection.create(on.doc, 12)))
  expect(attrs(third.apply(toggleList(third, third.tr, look, 'number')))[2].num).toBe(a.num)
  const deep = on.apply(shiftLevel(on, on.tr, look, 1))
  expect(attrs(deep)[0].level).toBe(1)
  const off = on.apply(toggleList(on, on.tr, look, 'number'))
  expect(attrs(off).map(x => listKind(look, x))).toEqual([null, null, null])
})
it('keeps ids unique, and the end of a section in its place', () => {
  const split = (at: number) => { const s = state([p('a', 'Hello', { sect: '<w:sectPr/>' })]); const t = s.apply(s.tr.split(at)); return attrs(t.apply(uniqueIds(t)!)) }
  const [a, b] = split(3)
  expect(a).toMatchObject({ id: 'a', sect: null }); expect(b.sect).toBe('<w:sectPr/>'); expect(b.id).toMatch(/^x/)
  const [first, second] = split(1)
  expect(first.id).toMatch(/^x/); expect(second.id).toBe('a')
  expect(uniqueIds(state([p('a', 'x'), p('b', 'y')]))).toBeNull()
})
it('goes back to plain text after a heading', () => {
  const heading = look.styles.find(s => s.name === 'heading 1')!.id
  const s = state([p('a', 'Title', { style: heading, align: 'center' })], 6)
  expect(attrs(s.apply(afterSplit(s.tr.split(6), look, true)))[1]).toMatchObject({ style: look.normal, align: null })
  expect(attrs(s.apply(afterSplit(s.tr.split(4), look, false)))[1].style).toBe(heading)
})
it('lets a new style show, and keeps a word in bold', () => {
  const run = { type: 'run', attrs: { xml: '<w:rFonts w:ascii="Arial"/><w:sz w:val="20"/><w:lang w:val="pt-BR"/>' } }
  const s = state([{ type: 'paragraph', attrs: { id: 'a' }, content: [{ type: 'text', text: 'All ', marks: [run, { type: 'size', attrs: { pt: 9 } }] }, { type: 'text', text: 'one', marks: [run, { type: 'size', attrs: { pt: 9 } }, { type: 'bold' }] }] } as Node])
  const out = s.apply(setStyle(s, s.tr, look, 'Heading1')).doc.firstChild!
  expect(out.children.map(c => c.marks.map(m => m.type.name))).toEqual([['run'], ['run', 'bold']])
  expect(out.firstChild!.marks[0].attrs.xml).toBe('<w:lang w:val="pt-BR"/>')
  const plain = s.apply(clearFormat(s, s.tr)).doc.firstChild!
  expect(plain.childCount).toBe(1); expect(plain.firstChild!.marks).toEqual([])
})
it('draws what changed at the right places', () => {
  const { doc } = state([p('a', 'Pay in 15 days'), p('b', 'New')])
  const found = drawChanges(doc, [{ id: 'a', kind: 'changed', ranges: [[7, 9]] }, { id: 'b', kind: 'added' }, { id: 'zz', kind: 'format' }], 'body', '').find()
  expect(found.map(d => doc.textBetween(d.from, d.to))).toEqual(['15', 'New'])
  expect(drawChanges(doc, [{ id: 'b', kind: 'changed', ranges: [[2, 90]] }], 'body', '').find().map(d => doc.textBetween(d.from, d.to))).toEqual(['w'])
})
it('finds words in any case, across formats', () => {
  const { doc } = state([p('a', 'a.b A.B'), { type: 'paragraph', attrs: { id: 'b' }, content: [{ type: 'text', text: 'Con' }, { type: 'text', text: 'trato', marks: [{ type: 'bold' }] }] } as Node])
  expect(search(doc, 'a.b')).toHaveLength(2)
  expect(search(doc, 'CONTRATO').map(([a, b]) => doc.textBetween(a, b))).toEqual(['Contrato'])
})
it('tells what is selected', () => {
  const nodes = [p('a', 'One'), p('b', 'Two')]
  expect(selected(state(nodes, 2, 8))).toEqual({ blocks: ['a', 'b'], text: 'ne\nTw' })
  expect(selected(state(nodes, 7))).toEqual({ blocks: ['b'], text: '' })
})
it('counts words in every language', () => {
  expect(countWords("O valor é R$ 1.500,00, não d'água.")).toBe(7)
  expect(countWords('你好 world')).toBe(3)
})
it('takes only addresses that are safe', () => {
  expect(['example.com/a', 'http://a.b', 'me@a.com', 'mailto:x@y.z', '#top', 'localhost:4690'].map(address)).toEqual(['https://example.com/a', 'http://a.b/', 'mailto:me@a.com', 'mailto:x@y.z', '#top', 'https://localhost:4690/'])
  for (const v of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'words here', '']) expect(address(v)).toBeNull()
})

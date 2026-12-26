import { EditorState } from '@tiptap/pm/state'
import { collab, getVersion, receiveTransaction, sendableSteps } from 'prosemirror-collab'
import { Step } from '@tiptap/pm/transform'
import { expect, it } from 'vitest'
import { canon } from '../server/docx-read.ts'
import { Live } from '../server/live.ts'
import { schema } from '../shared/schema.ts'
import { blocksOf } from '../shared/text.ts'
import type { Node, Snapshot, StepBatch } from '../shared/types.ts'
import { uniqueIds } from '../web/src/editing.ts'

const p = (id: string, text: string): Node => ({ type: 'paragraph', attrs: { id }, ...(text && { content: [{ type: 'text', text }] }) })
const doc = (...content: Node[]): Node => ({ type: 'doc', content })
const snap = (...content: Node[]): Snapshot => ({ body: doc(...content), header: null, footer: null })
/** Someone with the page open. */
class Person {
  state: EditorState
  constructor(private live: Live, readonly name: string) {
    this.state = EditorState.create({ doc: schema().nodeFromJSON(live.snapshot().body), plugins: [collab({ version: live.versions().body!, clientID: name })] })
  }
  type(at: number, text: string) { this.state = this.state.apply(this.state.tr.insertText(text, at)); return this }
  split(at: number) { this.state = this.state.apply(this.state.tr.split(at)); const fix = uniqueIds(this.state); if (fix) this.state = this.state.apply(fix); return this }
  send() { const s = sendableSteps(this.state); return s && this.live.push('body', s.version, s.steps.map(x => x.toJSON()), this.name) }
  pull() {
    for (const b of this.live.since({ ...this.live.versions(), body: getVersion(this.state) })!) this.take(b)
    return this
  }
  take(b: StepBatch) { this.state = this.state.apply(receiveTransaction(this.state, b.steps.map(s => Step.fromJSON(schema(), s)), b.clients)) }
  get text() { return this.state.doc.textBetween(0, this.state.doc.content.size, '|') }
}
const text = (l: Live) => schema().nodeFromJSON(l.snapshot().body).textBetween(0, schema().nodeFromJSON(l.snapshot().body).content.size, '|')
const settle = (...all: Person[]) => { for (const x of all) { x.pull(); x.send() } for (const x of all) x.pull() }

it('keeps what two people type at the same place', () => {
  const live = new Live(snap(p('a', 'Hello')))
  const ana = new Person(live, 'ana'), beto = new Person(live, 'beto')
  ana.type(3, 'AAA'); beto.type(3, 'BBB')
  expect(ana.send()).toMatchObject({ part: 'body', from: 0, clients: ['ana'] })
  expect(beto.send()).toBeNull()
  settle(ana, beto)
  expect(ana.text).toMatch(/AAA/); expect(ana.text).toMatch(/BBB/); expect(ana.text).toHaveLength(11)
  expect(beto.state.doc.eq(ana.state.doc)).toBe(true); expect(text(live)).toBe(ana.text)
})
it('knows a change it already has, when the answer was lost', () => {
  const live = new Live(snap(p('a', 'Hello')))
  const ana = new Person(live, 'ana').type(6, '!')
  ana.send(); expect(ana.send()).toBeNull()
  expect(ana.pull().text).toBe('Hello!'); expect(sendableSteps(ana.state)).toBeNull()
})
it('gives every block one id, also when two people split the same one', () => {
  const live = new Live(snap(p('a', 'Hello world')))
  const ana = new Person(live, 'ana').split(4), beto = new Person(live, 'beto').split(8)
  ana.send(); settle(ana, beto)
  const ids = blocksOf(live.snapshot()).map(b => b.node.attrs!.id)
  expect(ids).toHaveLength(3); expect(new Set(ids).size).toBe(3)
  expect(ana.state.doc.eq(beto.state.doc)).toBe(true); expect(canon(ana.state.doc.toJSON())).toBe(canon(live.snapshot().body))
})
it('gives a new id to a block that came from another part', () => {
  const live = new Live({ ...snap(p('a', 'Hello')), header: doc(p('hp1', 'Top')) })
  const ana = new Person(live, 'ana')
  ana.state = ana.state.apply(ana.state.tr.insert(0, schema().nodeFromJSON(p('hp1', 'Top')))); ana.send(); ana.pull()
  const ids = blocksOf(live.snapshot()).map(b => b.node.attrs!.id)
  expect(ids.filter(x => x === 'hp1')).toHaveLength(1); expect(live.snapshot().header!.content![0].attrs!.id).toBe('hp1')
  expect(ana.state.doc.firstChild!.attrs.id).toBe(live.snapshot().body.content![0].attrs!.id)
})
it('puts a whole new version under what is still being typed', () => {
  const live = new Live(snap(p('a', 'Ten days'), p('b', 'Two'), p('c', 'Three')))
  const ana = new Person(live, 'ana').type(14, '!!')
  live.replace(snap(p('a', 'Fifteen days'), p('b', 'Two'), p('c', 'THREE')))
  expect(ana.pull().text).toBe('Fifteen days|Two!!|THREE')
  live.replace(snap(p('n', 'New'), p('c', 'THREE')))
  expect(text(live)).toBe('New|THREE'); expect(canon(live.snapshot().body)).toBe(canon(doc(p('n', 'New'), p('c', 'THREE'))))
})
it('keeps a word typed inside a paragraph that Claude changed elsewhere', () => {
  const live = new Live(snap(p('a', 'Pay in ten days, by bank transfer')))
  const ana = new Person(live, 'ana').type(34, ' only')
  live.replace(snap(p('a', 'Pay in 15 days, by bank transfer')))
  expect(ana.pull().text).toBe('Pay in 15 days, by bank transfer only')
})
it('cannot follow a version that gains or loses a header', () => {
  const live = new Live(snap(p('a', 'x')))
  expect(live.replace({ ...snap(p('a', 'x')), header: doc(p('hp1', 'Top')) })).toBeNull()
})
it('refuses what does not fit, and changes nothing', () => {
  const live = new Live(snap(p('a', 'Hello')))
  const insert = (content: object[]) => [{ stepType: 'replace', from: 0, to: 0, slice: { content } }]
  const good = insert([p('n', 'ok')])[0]
  for (const bad of [[{ stepType: 'nope' }], insert([{ type: 'script' }]), insert([{ type: 'text', text: 'loose' }]), [{ stepType: 'replace', from: 0, to: 900 }], [good, { stepType: 'replace', from: 0, to: 900 }]])
    expect(() => live.push('body', 0, bad, 'x'), JSON.stringify(bad)).toThrow()
  expect(() => live.push('header', 0, [good], 'x')).toThrow()
  expect(live.versions().body).toBe(0); expect(text(live)).toBe('Hello')
})
it('does not keep a header that nobody wrote in', () => {
  const live = new Live(snap(p('a', 'x')))
  const made = live.addPart('header')
  expect(live.addPart('header')).toEqual(made)
  expect(live.versions()).toEqual({ body: 0, header: 0, footer: null }); expect(live.snapshot().header).toBeNull()
  live.push('header', 0, [{ stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'text', text: 'Top' }] } }], 'x')
  expect(live.snapshot().header!.content![0].content![0].text).toBe('Top')
})
it('leaves the blocks nobody touched as they were', () => {
  const kept = { ...p('b', 'Kept'), attrs: { id: 'b', ppr: '<w:keepNext/>', sect: '<w:sectPr/>' } }
  const live = new Live(snap(p('a', 'One'), kept)), before = canon(doc(kept))
  const ana = new Person(live, 'ana').type(2, 'x').split(3); ana.send()
  expect(canon(doc(live.snapshot().body.content!.at(-1)!))).toBe(before)
})
it('forgets old steps, and says so', () => {
  const live = new Live(snap(p('a', 'x')))
  const ana = new Person(live, 'ana')
  for (let i = 0; i < 5100; i++) { ana.type(1, 'a'); if (i % 300 === 299) { ana.send(); ana.pull() } }
  ana.send()
  expect(live.since({ body: 0, header: null, footer: null } as never)).toBeNull()
  expect(live.since({ ...live.versions(), body: 5000 })).toHaveLength(1)
})

it('keeps words typed between blocks that change, when a block is added or moved', () => {
  const live = new Live(snap(p('a', 'One'), p('b', 'Two'), p('c', 'Three'), p('d', 'Four')))
  const ana = new Person(live, 'ana').type(9, ' and these words')
  live.replace(snap(p('t', 'Title'), p('a', 'One'), p('b', 'Two'), p('d', 'Four'), p('c', 'Third')))
  expect(ana.pull().text).toBe('Title|One|Two and these words|Four|Third')
  ana.send(); expect(text(live)).toBe(ana.pull().text)
})
it('goes between any two versions', () => {
  let seed = 7
  const any = (n: number) => (seed = seed * 48271 % 2147483647) % n
  for (let i = 0; i < 300; i++) {
    const version = () => { const ids = 'abcdefgh'.split('').filter(() => any(3)); for (let k = ids.length - 1; k > 0; k--) { const r = any(k + 1); if (any(2)) [ids[k], ids[r]] = [ids[r], ids[k]] } return snap(...(ids.length ? ids : ['z']).map(x => p(x, 'text '.repeat(any(3)) + any(3)))) }
    const live = new Live(version()), ana = new Person(live, 'ana'), next = version()
    live.replace(next)
    expect(canon(live.snapshot().body)).toBe(canon(schema().nodeFromJSON(next.body).toJSON())); expect(ana.pull().state.doc.eq(schema().nodeFromJSON(next.body))).toBe(true)
  }
})
it('refuses values that could not be drawn or saved', () => {
  const live = new Live(snap(p('a', 'Hello')))
  const put = (node: object) => () => live.push('body', 0, [{ stepType: 'replace', from: 7, to: 7, slice: { content: [node] } }], 'eva')
  const marked = (type: string, attrs: object) => put({ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type, attrs }] }] })
  const cell = (attrs: object) => put({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs, content: [{ type: 'paragraph' }] }] }] })
  for (const attrs of [{ ppr: 5 }, { ppr: null }, { style: { a: 1 } }, { level: 99 }, { align: 'left;x' }]) expect(put({ type: 'paragraph', attrs }), JSON.stringify(attrs)).toThrow()
  for (const [type, attrs] of [['color', { hex: '#ff0000;position:fixed;inset:0' }], ['font', { name: 'A";position:fixed' }], ['size', { pt: '9pt;x' }], ['highlight', { name: 'constructor' }], ['script', { at: 'sub;x' }], ['run', { xml: 1 }]] as const) expect(marked(type, attrs), type).toThrow()
  for (const attrs of [{ colspan: 400_000_000 }, { colspan: 0 }, { rowspan: 1e9 }, { fill: 'red;x' }, { colwidth: 'x' }]) expect(cell(attrs), JSON.stringify(attrs)).toThrow()
  expect(live.versions().body).toBe(0)
  expect(marked('color', { hex: '#ff0000' })).not.toThrow()
})

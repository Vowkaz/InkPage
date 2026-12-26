import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { history, undo } from '@tiptap/pm/history'
import { EditorState } from '@tiptap/pm/state'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../server/app.ts'
import { schema } from '../shared/schema.ts'
import { PARTS, readable } from '../shared/text.ts'
import type { DocContent, Part } from '../shared/types.ts'
import { LiveClient, liveSteps, type View } from '../web/src/live.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number
const pages: Page[] = []
async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const res = await ctx.app.inject({ method, url: `/api/docs/${id}${url}`, ...(payload && { payload }) })
  if (res.statusCode >= 400) throw Object.assign(new Error(res.json().error), { status: res.statusCode })
  return res.body ? res.json() : undefined
}
/** A page without a screen. `deaf` is one that gets no events, `lose` loses the answer of the next send. */
class Page {
  views: Partial<Record<Part, View>> = {}
  errors: string[] = []; lostWords: string[] = []; pulls = 0; offline = false; lose = false; restarts = 0
  stop = () => {}
  live: LiveClient
  constructor(readonly name: string) {
    this.live = new LiveClient({
      send: async b => { await call('POST', '/steps', b); if (this.lose) { this.lose = false; throw Object.assign(new Error('lost'), { status: 0 }) } },
      since: async (epoch, at) => { this.pulls++; if (this.offline) throw Object.assign(new Error('offline'), { status: 0 }); return call('GET', `/steps?epoch=${epoch}&${PARTS.map(p => `${p}=${at[p] ?? 'none'}`).join('&')}`) },
      load: () => call('GET', '/content'),
    }, { view: p => this.views[p], restart: async c => { this.restarts++; this.show(c) }, failed: e => { this.errors.push(e.message) }, lost: w => { this.lostWords.push(w) } }, name)
    pages.push(this)
  }
  show(c: DocContent) {
    this.views = {}
    for (const p of PARTS) if (c[p]) {
      const v: View = { state: EditorState.create({ doc: schema().nodeFromJSON(c[p]), plugins: [history(), liveSteps(c.versions[p]!, this.name)] }), dispatch: tr => { v.state = v.state.apply(tr); if (tr.docChanged) this.live.changed() } }
      this.views[p] = v
    }
  }
  async open(deaf = false) {
    const c = await call('GET', '/content'); this.show(c); this.live.opened(c)
    if (!deaf) this.stop = await ctx.docs.watch(id, e => { if (e.type === 'steps') this.live.receive(e.epoch, e.batches); if (e.type === 'state') { this.live.lock(!!e.state.turn); this.live.at(e.state.live) } })
    return this
  }
  type(text: string, at = 1) { const v = this.views.body!; v.dispatch(v.state.tr.insertText(text, at)); return this }
  get text() { return readable(this.views.body!.state.doc.toJSON()) }
}
const words = async () => readable((await call('GET', '/content')).body)
const restartApp = async () => { await ctx.app.close(); ctx = await buildApp(dir) }

beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), 'inkpage-live-')); ctx = await buildApp(dir); id = (await ctx.app.inject({ method: 'POST', url: '/api/docs', payload: { name: 'T' } })).json().id })
afterEach(async () => { for (const p of pages.splice(0)) { p.stop(); (p.live as any).later = () => {}; clearTimeout((p.live as any).timer) } await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

it('shows to each what the other types, at the same time and place', async () => {
  const ana = await new Page('ana').open(), beto = await new Page('beto').open()
  ana.type('AAA'); beto.type('BBB')
  await Promise.all([ana.live.settle(), beto.live.settle()])
  await expect.poll(() => ana.text === beto.text && ana.text.length).toBe(6)
  expect(ana.text).toContain('AAA'); expect(ana.text).toContain('BBB'); expect(await words()).toBe(ana.text)
})
it('ends the same for everyone after a lot of typing at once', async () => {
  const all = await Promise.all(['a', 'b', 'c', 'd'].map(n => new Page(n).open()))
  for (let i = 0; i < 25; i++) { for (const p of all) p.type(p.name, 1 + (i * 7) % (p.text.length + 1)); if (i % 5 === 0) await Promise.race(all.map(p => p.live.settle())) }
  await expect.poll(async () => { await Promise.all(all.map(p => p.live.settle())); return new Set(all.map(p => p.text)).size }).toBe(1)
  expect([...all[0].text].sort().join('')).toBe(['a', 'b', 'c', 'd'].map(x => x.repeat(25)).join('')); expect(await words()).toBe(all[0].text)
})
it('undoes only what this person typed', async () => {
  const ana = await new Page('ana').open(), beto = await new Page('beto').open()
  ana.type('Ana '); await ana.live.settle(); beto.type('Beto ', 5); await beto.live.settle()
  await expect.poll(() => ana.text).toBe('Ana Beto ')
  undo(ana.views.body!.state, tr => ana.views.body!.dispatch(tr)); await ana.live.settle()
  await expect.poll(() => beto.text).toBe('Beto ')
})
it('brings what an event did not', async () => {
  const ana = await new Page('ana').open(), deaf = await new Page('deaf').open(true)
  ana.type('One'); await ana.live.settle()
  expect(deaf.text).toBe('')
  deaf.live.at((await ctx.docs.state(id)).live)
  await expect.poll(() => deaf.text).toBe('One')
})
it('does not write twice when an answer is lost', async () => {
  const ana = await new Page('ana').open(true)
  ana.lose = true
  expect(await ana.type('Once').live.settle()).toBe(false); expect(ana.errors).toEqual(['lost'])
  expect(await ana.live.settle()).toBe(true); expect(await words()).toBe('Once')
})
it('sends after a restart of the app what was still only here', async () => {
  const ana = await new Page('ana').open()
  await ana.type('Before ').live.settle(); ana.stop()
  await restartApp()
  expect(await ana.type('after', 8).live.settle()).toBe(true)
  expect(await words()).toBe('Before after'); expect(ana.text).toBe('Before after'); expect(ana.live.conflict.value).toBe(false)
})
it('keeps the text on the screen when the document is another after a restart', async () => {
  const ana = await new Page('ana').open()
  await ana.type('Shared ').live.settle(); ana.stop()
  await restartApp()
  const other = await new Page('other').open(); await other.type('X').live.settle(); other.stop(); await restartApp()
  expect(await ana.type('mine', 8).live.settle()).toBe(false)
  expect(ana.live.conflict.value).toBe(true); expect(ana.text).toBe('Shared mine'); expect(await words()).toBe('XShared ')
  await ana.live.discard()
  expect(ana.text).toBe('XShared '); expect(ana.live.conflict.value).toBe(false); expect(ana.live.pending.value).toBe(false)
})
it('holds what is typed while Claude works, and puts it on top', async () => {
  const ana = await new Page('ana').open()
  await ana.type('Pay in ten days').live.settle()
  const o = await (ctx.docs as any).get(id)
  o.turn = { phase: 'writing', abort: new AbortController(), done: Promise.resolve() }
  expect(await ana.type(' only', 16).live.settle()).toBe(false); expect(ana.errors).toEqual([])
  o.turn = null
  const c = await call('GET', '/content'); c.body.content[0].content[0].text = 'Pay in 15 days'
  await ctx.docs.save(id, { ...c, by: 'program' })
  await expect.poll(() => ana.live.settle()).toBe(true)
  expect(await words()).toBe('Pay in 15 days only')
})
it('sends the rest when the page closes', async () => {
  const ana = await new Page('ana').open(); ana.type('Bye')
  const sent = ana.live.close(); ana.views = {}
  await sent; expect(await words()).toBe('Bye')
})
it('begins again after Claude, but not with something unsent', async () => {
  const ana = await new Page('ana').open(); await ana.type('x').live.settle()
  expect(await ana.live.fresh()).toBe(true); expect(ana.restarts).toBe(1)
  expect(undo(ana.views.body!.state)).toBe(false)
  ana.type('y'); expect(await ana.live.fresh()).toBe(false); expect(ana.text).toBe('yx')
})

it('says which words are gone when what was around them was rewritten', async () => {
  const ana = await new Page('ana').open(true)
  ana.type('one two three'); await ana.live.settle()
  ana.type(' lost words', 8)
  const { epoch, versions } = await call('GET', '/content') as DocContent
  await call('POST', '/steps', { epoch, part: 'body', version: versions.body, client: 'beto', steps: [{ stepType: 'replace', from: 1, to: 14, slice: { content: [{ type: 'text', text: 'new' }] } }] })
  await ana.live.settle()
  expect(ana.lostWords).toEqual([' lost words']); expect(ana.text).toBe('new'); expect(await words()).toBe('new')
})
it('brings what it missed as soon as it can, with nothing of its own to send', async () => {
  const ana = await new Page('ana').open(true), beto = await new Page('beto').open(true)
  beto.type('Hello'); await beto.live.settle()
  ana.offline = true
  ana.live.at((await ctx.docs.state(id)).live)
  await expect.poll(() => ana.pulls).toBe(1)
  ana.offline = false
  await expect.poll(() => ana.text, { timeout: 4000 }).toBe('Hello')
})

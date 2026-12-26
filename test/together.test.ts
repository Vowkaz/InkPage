import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../server/app.ts'
import { readDocx } from '../server/docx-read.ts'
import { Package } from '../server/docx-xml.ts'
import { readable } from '../shared/text.ts'
import type { DocContent, Node } from '../shared/types.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number
const log = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
const post = (url: string, payload: object) => ctx.app.inject({ method: 'POST', url, payload })
const js = (code: string) => `\`\`\`js\n${code}\n\`\`\``
const replies = (...r: unknown[]) => { rmSync(join(dir, 'log'), { force: true }); writeFileSync(join(dir, 'replies'), JSON.stringify(r)) }
const ask = async (more: object, ...r: unknown[]) => { replies(...r); await post(`/api/docs/${id}/messages`, { text: 'do it', ...more }); await ctx.docs.settled(id) }
const state = () => ctx.docs.state(id)
const content = async (): Promise<DocContent> => (await ctx.app.inject(`/api/docs/${id}/content`)).json()
const words = async () => readable((await content()).body)
const save = async (change: (body: Node) => void, more: object = {}) => { const { version, body, header, footer } = await content(); change(body); return ctx.app.inject({ method: 'PUT', url: `/api/docs/${id}/content`, payload: { version, by: 'me', body, header, footer, ...more } }) }
const write = (text: string) => (b: Node) => { b.content![0].content = [{ type: 'text', text }] }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inkpage-test-'))
  process.env.INKPAGE_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  process.env.FAKE_LOG = join(dir, 'log')
  process.env.FAKE_REPLIES = join(dir, 'replies')
  ctx = await buildApp(dir)
  id = (await post('/api/docs', { name: 'Test' })).json().id
})
afterEach(async () => { await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

const ana = { id: 'a1', name: 'Ana' }, beto = { id: 'b2', name: 'Beto' }
const type = async (text: string, who?: typeof ana, more: object = {}) => {
  const { epoch, versions } = await content()
  return ctx.docs.steps(id, { epoch, part: 'body', version: versions.body!, client: who?.id ?? 'x', steps: [{ stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'text', text }] } }], ...more }, who)
}
it('keeps what several people write in one revision, with their names', async () => {
  await type('One', ana); await type('Two ', beto); await type('Zero ', ana)
  expect(await words()).toBe('Zero Two One')
  const s = await state()
  expect(s.revisions.map(r => r.kind)).toEqual(['import', 'manual'])
  expect(s.revisions[1].authors.map(a => a.name).sort()).toEqual(['Ana', 'Beto'])
})
it('keeps by itself, a moment later', async () => {
  await type('Soon', ana)
  expect(readable(ctx.docs.store.snapshot(id)!.body)).toBe('')
  await expect.poll(() => readable(ctx.docs.store.snapshot(id)!.body), { timeout: 2000 }).toBe('Soon')
})
it('loses nothing when the app closes right after', async () => {
  await type('Last words')
  await ctx.app.close(); ctx = await buildApp(dir)
  expect(await words()).toBe('Last words')
})
it('exports and asks with the latest steps', async () => {
  await type('Fresh')
  const out = await ctx.app.inject(`/api/docs/${id}/export`)
  expect(readable((await readDocx(await Package.open(out.rawPayload))).snapshot.body)).toBe('Fresh')
  await type('Very ')
  await ask({}, js('replace("Fresh", "New")'), 'OK')
  expect(log()[0].input).toContain('Very Fresh'); expect(await words()).toBe('Very New')
})
it('takes no steps while Claude works, on an old version, or from before a restart', async () => {
  replies({ hang: true })
  const { epoch } = await content()
  await post(`/api/docs/${id}/messages`, { text: 'x' })
  await expect(type('no')).rejects.toMatchObject({ status: 409 })
  await post(`/api/docs/${id}/cancel`, {}); await ctx.docs.settled(id)
  await type('yes')
  await expect(type('no', undefined, { version: 0 })).rejects.toMatchObject({ status: 409 })
  await expect(type('no', undefined, { steps: [{ stepType: 'x' }] })).rejects.toMatchObject({ status: 400 })
  await ctx.app.close(); ctx = await buildApp(dir)
  await content()
  await expect(type('no', undefined, { epoch })).rejects.toMatchObject({ status: 410 })
  expect(await words()).toBe('yes')
})
it('sends what Claude, an undo and a program did to the pages that are open', async () => {
  const seen: string[] = []
  await content()
  const stop = await ctx.docs.watch(id, e => { seen.push(e.type) })
  for (const change of [() => save(write('Program')), () => ask({}, js('insert({ end: "body" }, "Claude")'), 'OK'), async () => post(`/api/docs/${id}/revert`, { revision: (await state()).revisions.at(-1)!.id })]) {
    seen.length = 0
    await change()
    expect(seen).toContain('steps'); expect(seen.indexOf('steps')).toBeLessThan(seen.lastIndexOf('state'))
  }
  stop()
  expect(await words()).toBe('Program')
})
it('adds a header, which only counts once written in', async () => {
  expect((await post(`/api/docs/${id}/part`, { part: 'header' })).statusCode).toBe(204)
  const { header, versions, epoch } = await content()
  expect(header).toBeTruthy(); expect(versions.header).toBe(0); expect((await state()).revisions).toHaveLength(1)
  await ctx.docs.steps(id, { epoch, part: 'header', version: 0, client: 'x', steps: [{ stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'text', text: 'Top' }] } }] })
  const out = await ctx.app.inject(`/api/docs/${id}/export`)
  expect(readable((await readDocx(await Package.open(out.rawPayload))).snapshot.header!)).toBe('Top')
  expect((await ctx.app.inject(`/api/docs/${id}/steps?epoch=${epoch}&body=0&header=0&footer=none`)).json().batches).toHaveLength(1)
  expect((await ctx.app.inject(`/api/docs/${id}/steps?epoch=old&body=0&header=0&footer=none`)).statusCode).toBe(410)
})
it('opens a database from before people wrote together', async () => {
  await save(write('Old')); await ctx.app.close()
  const db = new Database(join(dir, 'inkpage.db')); db.exec('ALTER TABLE revisions DROP COLUMN authors'); db.close()
  ctx = await buildApp(dir)
  expect((await state()).revisions[1].authors).toEqual([]); expect(await words()).toBe('Old')
})

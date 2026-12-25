import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildApp } from '../server/app.ts'
import { claudeEnv, explain } from '../server/claude.ts'
import { readDocx } from '../server/docx-read.ts'
import { Package } from '../server/docx-xml.ts'
import { readable } from '../shared/text.ts'
import type { DocContent, Node } from '../shared/types.ts'
import { docx, p, PNG } from './docx-files.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number
const log = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
const post = (url: string, payload: object) => ctx.app.inject({ method: 'POST', url, payload })
const js = (code: string) => `\`\`\`js\n${code}\n\`\`\``
const replies = (...r: unknown[]) => { rmSync(join(dir, 'log'), { force: true }); writeFileSync(join(dir, 'replies'), JSON.stringify(r)) }
const ask = async (more: object, ...r: unknown[]) => { replies(...r); await post(`/api/docs/${id}/messages`, { text: 'do it', ...more }); await ctx.docs.settled(id) }
const state = () => ctx.docs.state(id)
const last = async () => (await state()).messages.at(-1)!
const content = async (): Promise<DocContent> => (await ctx.app.inject(`/api/docs/${id}/content`)).json()
const words = async () => readable((await content()).body)
const upload = (url: string, name: string, data: Buffer) => { const b = 'xxBOUNDARYxx'; return ctx.app.inject({ method: 'POST', url, headers: { 'content-type': `multipart/form-data; boundary=${b}` }, payload: Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n`), data, Buffer.from(`\r\n--${b}--\r\n`)]) }) }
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

it('runs the script, has it checked, and keeps it as one revision', async () => {
  await ask({}, js('insert({ end: "body" }, "Hello world")'), 'OK')
  expect(await words()).toBe('Hello world')
  const s = await state()
  expect(s.turn).toBeNull()
  expect(await last()).toMatchObject({ text: 'Done.', status: 'ok', steps: ['Added 1 paragraph'], revisionId: s.revisions.at(-1)!.id })
  expect(s.revisions.at(-1)).toMatchObject({ kind: 'claude', label: 'do it' })
  const [write, check] = log()
  expect(write).toMatchObject({ session: null, tools: '' }); expect(check).toMatchObject({ session: 'session-0', tools: '' })
  expect(check.input).toContain('Hello world')
  await post(`/api/docs/${id}/revert`, { revision: s.revisions.at(-1)!.id }); expect(await words()).toBe('')
  await post(`/api/docs/${id}/revert`, { revision: (await state()).revisions.at(-1)!.id }); expect(await words()).toBe('Hello world')
})
it('runs a corrected script on the original, and gives up after four', async () => {
  await ask({}, js('insert({ end: "body" }, "Wrong")'), `Oops.\n${js('insert({ end: "body" }, "Right")')}`, 'OK')
  expect(await words()).toBe('Right')
  await ask({}, ...Array(5).fill(js('insert({ end: "body" }, "x")')))
  expect(await last()).toMatchObject({ status: 'error', text: expect.stringMatching(/not right after 4 tries[^]*No changes were kept/) })
  expect(await words()).toBe('Right')
})
it('answers a question without a revision', async () => {
  await ask({}, js('reply("There are 0 words.")'))
  expect(await last()).toMatchObject({ text: 'There are 0 words.', status: 'ok', revisionId: null })
  expect((await state()).revisions).toHaveLength(1)
})
it('searches in a separate call that never sees the document', async () => {
  await save(write('Segredo'))
  const found = JSON.stringify([{ question: 1, answer: '1.1642%', sources: [{ title: 'BCB', url: 'https://bcb.gov.br/cdi' }] }])
  await ask({ web: true }, '```search\nCDI in January 2026?\n```', found, js('insert({ end: "body" }, "1.1642%")'), 'OK')
  const calls = log()
  expect(calls.map(c => [c.tools, c.allowed])).toEqual([['', null], ['WebSearch', 'WebSearch'], ['', null], ['', null]])
  expect(calls[1].input).not.toContain('Segredo')
  expect((await last()).web).toMatchObject([{ question: 'CDI in January 2026?' }])
  await ask({}, '```search\nx\n```')
  expect(await last()).toMatchObject({ text: 'This needs the web. Turn on Web and send it again.' })
})
it('stops a request and changes nothing', async () => {
  replies({ hang: true })
  await post(`/api/docs/${id}/messages`, { text: 'x' })
  expect((await save(write('no'))).statusCode).toBe(409)
  await post(`/api/docs/${id}/cancel`, {}); await ctx.docs.settled(id)
  expect(await last()).toMatchObject({ status: 'cancelled' })
})
it('saves what is typed, in one version while it goes on', async () => {
  expect((await save(write('One'))).json()).toEqual({ version: 3 })
  await save(write('One two'))
  const s = await state()
  expect(s).toMatchObject({ version: 4, by: 'me' })
  expect(s.revisions.map(r => r.kind)).toEqual(['import', 'manual'])
  expect(s.revisions[1].changes).toMatchObject([{ kind: 'changed', ranges: [[0, 7]] }])
  // Nothing new, so no new version.
  expect((await save(() => {})).json()).toEqual({ version: 4 })
  await post(`/api/docs/${id}/revert`, { revision: s.revisions[1].id }); expect(await words()).toBe('')
})
it('refuses what was written on an old version, or is not a document', async () => {
  await save(write('One'))
  expect((await save(write('Old'), { version: 2 })).statusCode).toBe(409)
  expect((await save(b => { b.content![0].type = 'script' })).statusCode).toBe(400)
  expect((await save(b => { b.content![0].content = [{ type: 'table', content: [] }] })).statusCode).toBe(400)
  expect(await words()).toBe('One')
})
it('opens a .docx, shows its pictures and exports it', async () => {
  const file = await docx(p('Prazo de 10 dias'))
  const res = await upload('/api/import', 'Meu contrato.docx', file)
  id = res.json().id
  expect(await state()).toMatchObject({ name: 'Meu contrato', revisions: [{ label: 'Opened Meu contrato.docx' }] })
  const image = await ctx.app.inject(`/api/docs/${id}/media?path=word/media/image1.png`)
  expect(image.rawPayload).toEqual(PNG); expect(image.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff' })
  expect((await ctx.app.inject(`/api/docs/${id}/media?path=word/document.xml`)).statusCode).toBe(404)
  await ask({}, js('replace("10", "15")'), 'OK')
  const out = await ctx.app.inject(`/api/docs/${id}/export?format=docx`)
  expect(out.headers['content-disposition']).toContain("filename*=UTF-8''Meu%20contrato.docx")
  expect(readable((await readDocx(await Package.open(out.rawPayload))).snapshot.body)).toBe('Prazo de 15 dias')
  expect((await upload('/api/import', 'a.pdf', PNG)).json()).toEqual({ error: 'Only .docx files can be opened.' })
  expect((await upload('/api/import', 'a.docx', PNG)).json()).toEqual({ error: 'This file could not be read as .docx.' })
})
it('takes images, and only images', async () => {
  const { media } = (await upload(`/api/docs/${id}/media`, 'a.png', PNG)).json()
  expect(media).toMatch(/^[0-9a-f]{64}\.png$/)
  await save(b => { b.content![0].content = [{ type: 'image', attrs: { media, width: 5, height: 5 } }] })
  const out = await ctx.app.inject(`/api/docs/${id}/export`)
  expect(await (await Package.open(out.rawPayload)).data(`word/media/${media}`)).toEqual(PNG)
  expect((await upload(`/api/docs/${id}/media`, 'a.svg', Buffer.from('<svg/>'))).statusCode).toBe(400)
})
it('keeps documents and versions when the app restarts', async () => {
  await save(write('Kept'))
  await ctx.app.close()
  ctx = await buildApp(dir)
  expect(await content()).toMatchObject({ version: 3 }); expect(await words()).toBe('Kept')
  await ctx.app.inject({ method: 'DELETE', url: `/api/docs/${id}` })
  expect((await ctx.app.inject(`/api/docs/${id}/content`)).json()).toEqual({ error: 'This document does not exist.' })
})
it('is closed to other sites', async () => {
  expect((await ctx.app.inject({ url: '/api/docs', headers: { host: 'evil.com' } })).statusCode).toBe(403)
  expect((await ctx.app.inject({ url: '/api/docs', headers: { origin: 'https://evil.com' } })).statusCode).toBe(403)
})
it('uses the login of the person, never a key', () => {
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'x', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: '/bin' })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: '/bin' })
  expect(explain('Not logged in')).toMatch(/signed out/)
})
it('takes one request at a time, even when both waited for the document to open', async () => {
  await ctx.app.close(); ctx = await buildApp(dir)
  replies({ hang: true }, { hang: true })
  const both = await Promise.allSettled([1, 2].map(() => ctx.docs.ask(id, { text: 'x', model: 'haiku', web: false })))
  expect(both.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
  await ctx.docs.cancel(id); await ctx.docs.settled(id)
})
it('says that a request was cut off when the app stopped', async () => {
  ctx.docs.store.addMessage(id, { role: 'user', text: 'do it', status: 'ok', revisionId: null })
  await ctx.app.close(); ctx = await buildApp(dir)
  expect(await last()).toMatchObject({ role: 'claude', status: 'error', text: 'Something went wrong in the app. No changes were kept.' })
  expect((await state()).messages).toHaveLength(2)
})
it('refuses a file that unpacks to more than it says', async () => {
  const size = 401 * 1024 * 1024, real = Buffer.alloc(4)
  real.writeUInt32LE(size)
  const file = await docx('', { parts: { 'word/document.xml': ' '.repeat(size) } })
  const zip = await (await JSZip.loadAsync(file)).generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  for (let at = zip.indexOf(real); at >= 0; at = zip.indexOf(real, at + 4)) zip.writeUInt32LE(1000, at)
  expect((await upload('/api/import', 'a.docx', zip)).json()).toEqual({ error: 'This file is too large.' })
}, 60_000)
it('lets the page load nothing from outside, nor be put in a frame', async () => {
  const policy = (await ctx.app.inject('/api/docs')).headers['content-security-policy']
  expect(policy).toMatch(/default-src 'self'.*frame-ancestors 'none'/)
  expect(readFileSync('web/index.html', 'utf8')).not.toMatch(/<script(?![^>]*\bsrc=)/)
})

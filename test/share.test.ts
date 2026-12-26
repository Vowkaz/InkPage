import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildApp } from '../server/app.ts'
import { claudeEnv } from '../server/claude.ts'
import { reachable } from '../server/share.ts'
import { Store } from '../server/store.ts'
import { readable } from '../shared/text.ts'
import type { DocContent, DocState, Person, ServerEvent, ShareState } from '../shared/types.ts'

let dir: string, ctx: Awaited<ReturnType<typeof buildApp>>, id: number, other: number, base: string
const tabs = { ana: 'a'.repeat(32), bia: 'b'.repeat(32), eva: 'e'.repeat(32) }
const call = (method: string, url: string, body?: object, headers: Record<string, string> = {}, at = base) => fetch(at + url, {
  method, redirect: 'manual', headers: { ...(body && { 'content-type': 'application/json' }), ...headers }, ...(body && { body: JSON.stringify(body) }) })

interface Watching { events: ServerEvent[]; people: () => Person[]; you: () => Extract<ServerEvent, { type: 'you' }>; state: () => DocState; closed: boolean; close: () => void }
const open: Watching[] = []
/** Follows a document as a page does. */
function watch(tab: string, name = '', key = tab, at = base, headers: Record<string, string> = {}, doc = id): Promise<Watching> {
  return new Promise((done, fail) => {
    const req = get(`${at}/api/docs/${doc}/events?${new URLSearchParams({ tab, key, name })}`, { headers, agent: false }, res => {
      if (res.statusCode !== 200) { res.resume(); return fail(new Error(`${res.statusCode}`)) }
      const events: ServerEvent[] = []
      const last = <T extends ServerEvent['type']>(type: T) => events.findLast(e => e.type === type) as Extract<ServerEvent, { type: T }>
      const w: Watching = { events, people: () => last('people')?.people ?? [], you: () => last('you'), state: () => last('state').state, closed: false, close: () => req.destroy() }
      let text = ''
      res.setEncoding('utf8').on('data', d => {
        const parts = (text += d).split('\n\n')
        text = parts.pop()!
        for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)))
        if (last('people')) done(w)
      }).on('close', () => { w.closed = true }).on('error', () => {})
      open.push(w)
    })
    req.on('error', fail)
  })
}
const listen = async () => { await ctx.app.listen({ host: '127.0.0.1', port: 0 }); base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}` }
const create = async (name: string) => (await (await call('POST', '/api/docs', { name })).json()).id as number
async function restart() { open.splice(0).forEach(w => w.close()); await ctx.app.close(); ctx = await buildApp(dir); await listen() }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inkpage-share-'))
  process.env.INKPAGE_CLAUDE_BIN = resolve('test/fake-claude.mjs')
  ctx = await buildApp(dir); await listen()
  id = await create('Shared'); other = await create('Private')
})
afterEach(async () => { open.splice(0).forEach(w => w.close()); await ctx.app.close(); rmSync(dir, { recursive: true, force: true }) })

const share = async (role: 'read' | 'edit' = 'edit', renew = false, doc = id) => { const s = await (await call('PUT', `/api/docs/${doc}/share`, { role, renew })).json() as Extract<ShareState, { on: true }>; return { ...s, door: `http://127.0.0.1:${s.port}` } }
type Shared = Awaited<ReturnType<typeof share>>
const enter = (s: Shared, cookie = '', doc = id) => call('GET', `/join/${doc}/${s.key}`, undefined, cookie ? { cookie } : {}, s.door)
async function guest(s: Shared, tab: string) {
  const cookie = (await enter(s)).headers.get('set-cookie')!.split(';')[0]
  return { cookie, call: (method: string, url: string, body?: object) => call(method, url, body, { cookie, 'x-inkpage-tab': tab }, s.door), watch: (name = '') => watch(tab, name, tab, s.door, { cookie }) }
}
type Guest = Awaited<ReturnType<typeof guest>>
async function type(who: Pick<Guest, 'call'>, text: string) {
  const { epoch, versions } = await (await who.call('GET', `/api/docs/${id}/content`)).json() as DocContent
  return who.call('POST', `/api/docs/${id}/steps`, { epoch, part: 'body', version: versions.body, client: 'x', steps: [{ stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'text', text }] } }] })
}
const words = async () => readable(((await (await call('GET', `/api/docs/${id}/content`)).json()) as DocContent).body)

it('is closed until a document is shared, and only opens with its key', async () => {
  expect(await (await call('GET', `/api/docs/${id}/share`)).json()).toEqual({ on: false })
  const s = await share()
  expect((await share('read')).key).toBe(s.key)
  for (const url of ['/', '/api/docs', '/api/session', `/api/docs/${id}/content`, '/api/nothing']) expect((await call('GET', url, undefined, { cookie: `inkpage_guest=${'x'.repeat(24)}` }, s.door)).status, url).toBe(401)
  expect((await call('GET', `/join/${id}/${s.key}x`, undefined, {}, s.door)).status).toBe(404)
  expect((await enter(s, '', other)).status).toBe(404); expect((await call('GET', `/join/${id}/${s.key}`)).status).toBe(404)
  const res = await enter(s)
  expect(res.status).toBe(303); expect(res.headers.get('location')).toBe(`/#doc-${id}`); expect(res.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/)
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  expect((await call('GET', '/api/session', undefined, { cookie, origin: 'http://evil.com' }, s.door)).status).toBe(403)
  expect(await new Promise(done => get(`${s.door}/api/session`, { headers: { cookie, host: `evil.com:${s.port}` } }, r => { r.resume(); done(r.statusCode) }))).toBe(403)
})
it('shows a guest one document, and never the others', async () => {
  const eva = await guest(await share(), tabs.eva)
  expect(await (await eva.call('GET', '/api/session')).json()).toEqual({ team: false, account: null, guest: true })
  expect((await eva.call('GET', `/api/docs/${id}/content`)).status).toBe(200)
  const no = await eva.call('GET', `/api/docs/${other}/content`), none = await eva.call('GET', '/api/docs/9999/content')
  expect([no.status, await no.json()]).toEqual([none.status, await none.json()]); expect(no.status).toBe(404)
  await share('edit', false, other)
  expect((await eva.call('GET', `/api/docs/${other}/content`)).status).toBe(404)
})
it('opens to a guest only the routes on the list', async () => {
  const eva = await guest(await share(), tabs.eva)
  const free = ['GET /api/session', 'GET /api/login', 'GET /api/pdf', 'POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out', 'GET content', 'GET media', 'GET export', 'GET steps', 'GET events', 'POST presence', 'POST steps', 'POST part', 'POST media', 'POST messages', 'POST cancel', 'POST revert']
  const closed = ctx.routes.filter(r => r.includes(' /api/') && !r.startsWith('HEAD') && !free.includes(r.replace('/api/docs/:id/', '')))
  expect(closed).toEqual(expect.arrayContaining(['GET /api/docs', 'DELETE /api/docs/:id', 'PATCH /api/docs/:id', 'PUT /api/docs/:id/share', 'POST /api/import']))
  for (const r of closed) { const [m, url] = r.split(' '); expect((await eva.call(m, url.replace(':id', String(id)), m === 'GET' || m === 'DELETE' ? undefined : {})).status, r).toBe(403) }
})
it('lets a reader read, and nothing more', async () => {
  const eva = await guest(await share('read'), tabs.eva), w = await eva.watch('Eva')
  expect(w.state().role).toBe('read')
  expect((await type(eva, 'no')).status).toBe(403)
  for (const x of ['messages', 'revert', 'part', 'cancel', 'media']) expect((await eva.call('POST', `/api/docs/${id}/${x}`, {})).status, x).toBe(403)
  await share('edit')
  await expect.poll(() => w.state().role).toBe('edit'); expect((await type(eva, 'yes')).status).toBe(204)
  await share('read')
  await expect.poll(() => w.state().role).toBe('read'); expect((await type(eva, 'no')).status).toBe(403)
  expect(w.closed).toBe(false); expect(await words()).toBe('yes')
})
it('sends guests away with a new link, and when it ends', async () => {
  const s = await share(), eva = await guest(s, tabs.eva), w = await eva.watch(), ana = await watch(tabs.ana)
  const now = await share('edit', true)
  expect(now.key).not.toBe(s.key); expect(now.port).toBe(s.port)
  await expect.poll(() => w.closed).toBe(true); expect(w.events.at(-1)?.type).toBe('gone')
  await expect.poll(() => ana.people()).toHaveLength(1); expect(ana.closed).toBe(false)
  expect((await eva.call('GET', `/api/docs/${id}/content`)).status).toBe(401)
  expect((await enter(s)).status).toBe(404); expect((await enter(now)).status).toBe(303)
  expect(await (await call('DELETE', `/api/docs/${id}/share`)).json()).toEqual({ on: false })
  await expect(call('GET', '/', undefined, {}, s.door)).rejects.toThrow()
})
it('closes the door when the shared document is deleted, and tells who has it open', async () => {
  const s = await share(), w = await (await guest(s, tabs.eva)).watch()
  await call('DELETE', `/api/docs/${id}`)
  await expect.poll(() => w.closed).toBe(true); expect(w.events.at(-1)?.type).toBe('gone')
  await expect(call('GET', '/', undefined, {}, s.door)).rejects.toThrow()
})
it('keeps the link and the guests after a restart', async () => {
  const s = await share(), eva = await guest(s, tabs.eva)
  await restart()
  await expect.poll(async () => (await (await call('GET', `/api/docs/${id}/share`)).json())).toMatchObject({ on: true, key: s.key, port: s.port })
  expect((await eva.call('GET', `/api/docs/${id}/content`)).status).toBe(200)
})
it('shows who comes, where they are and who leaves, without their secrets', async () => {
  const ana = await watch(tabs.ana, 'Ana'), eva = await (await guest(await share(), tabs.eva)), w = await eva.watch()
  await expect.poll(() => ana.people().map(p => [p.n, p.name])).toEqual([[1, 'Ana'], [2, 'Guest 2']])
  expect((await eva.call('POST', `/api/docs/${id}/presence`, { name: ' Eva\n ', at: { part: 'body', from: 1, to: 3 } })).status).toBe(204)
  await expect.poll(() => ana.people()[1]).toMatchObject({ name: 'Eva', at: { part: 'body', from: 1, to: 3 } })
  expect((await type(eva, 'Hi')).status).toBe(204)
  await expect.poll(() => ana.state().revisions.at(-1)?.authors).toEqual([{ id: w.you().id, name: 'Eva' }])
  expect(JSON.stringify(ana.events)).not.toContain(tabs.eva); expect(JSON.stringify(ana.events)).not.toContain(eva.cookie.split('=')[1])
  w.close()
  await expect.poll(() => ana.people()).toHaveLength(1)
  await expect(watch('short')).rejects.toThrow('400')
})

const answers = (...replies: unknown[]) => { process.env.FAKE_LOG = join(dir, 'log'); process.env.FAKE_REPLIES = join(dir, 'replies'); rmSync(join(dir, 'log'), { force: true }); writeFileSync(join(dir, 'replies'), JSON.stringify(replies)) }
const calls = () => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { home?: string; leak?: string[] })
const request = { text: 'Private wish', model: 'sonnet', web: false }
const signIn = async (g: Guest) => { await g.call('POST', '/api/login', {}); expect((await g.call('POST', '/api/login/code', { code: 'good#code' })).status).toBe(204) }
const homes = () => (existsSync(join(dir, 'guests')) ? readdirSync(join(dir, 'guests')) : [])

it('lets each guest ask with their own account, in their own conversation', async () => {
  const s = await share(), eva = await guest(s, tabs.eva), bia = await guest(s, tabs.bia)
  answers('```search\nCDI?\n```', '[{"question":1,"answer":"1%"}]', 'Hi Eva', 'Hi owner')
  expect(await (await eva.call('GET', '/api/login')).json()).toEqual({ status: 'signed-out', local: false, own: true, signIn: 'none' })
  // Without an account of their own, the owner's is not used.
  expect((await eva.call('POST', `/api/docs/${id}/messages`, request)).status).toBe(202)
  await ctx.docs.settled(id); expect(existsSync(join(dir, 'log'))).toBe(false)
  await signIn(eva)
  expect(await (await bia.call('GET', '/api/login')).json()).toMatchObject({ status: 'signed-out' })
  const ana = await watch(tabs.ana, 'Ana'), evas = await eva.watch('Eva'), bias = await bia.watch()
  expect(evas.state().messages.at(-1)).toMatchObject({ status: 'error', text: expect.stringContaining('signed out') })
  process.env.ANTHROPIC_API_KEY = 'key'; process.env.CLAUDE_CODE_OAUTH_TOKEN = 'owner'
  await eva.call('POST', `/api/docs/${id}/messages`, { ...request, web: true }); await ctx.docs.settled(id)
  delete process.env.ANTHROPIC_API_KEY; delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  await expect.poll(() => evas.state().messages.at(-1)!.text).toBe('Hi Eva')
  await call('POST', `/api/docs/${id}/messages`, { ...request, text: 'Mine' }); await ctx.docs.settled(id)
  await expect.poll(() => ana.state().messages.map(m => m.text)).toEqual(['Mine', 'Hi owner'])
  expect(evas.state().messages).toHaveLength(4); expect(bias.state().messages).toEqual([])
  for (const w of [ana, bias]) expect(JSON.stringify(w.events)).not.toContain('Private wish')
  expect(calls().map(c => [!!c.home, c.leak ?? []])).toEqual([[true, []], [true, []], [true, []], [false, []]])
})
it('says that Claude is busy, and only lets the owner or who asked stop it', async () => {
  answers({ hang: true }, { hang: true })
  const s = await share(), eva = await guest(s, tabs.eva), bia = await guest(s, tabs.bia); await signIn(eva)
  const bias = await bia.watch()
  await eva.call('POST', `/api/docs/${id}/messages`, request)
  await expect.poll(() => bias.state().turn).toMatchObject({ other: true })
  expect((await bia.call('POST', `/api/docs/${id}/cancel`, {})).status).toBe(403)
  expect((await eva.call('POST', `/api/docs/${id}/cancel`, {})).status).toBe(202); await ctx.docs.settled(id)
  await eva.call('POST', `/api/docs/${id}/messages`, request)
  expect((await call('POST', `/api/docs/${id}/cancel`, {})).status).toBe(202); await ctx.docs.settled(id)
})
it('stops the request and erases the account of a guest whose link ends, but not on a restart', async () => {
  answers({ hang: true })
  const s = await share(), eva = await guest(s, tabs.eva); await signIn(eva)
  await restart(); await expect.poll(async () => (await (await call('GET', `/api/docs/${id}/share`)).json()).on).toBe(true)
  expect(homes()).toHaveLength(1)
  await eva.call('POST', `/api/docs/${id}/messages`, request)
  expect((await ctx.docs.state(id)).turn).toBeTruthy()
  const now = await share('edit', true)
  expect(homes()).toEqual([]); expect((await ctx.docs.state(id)).turn).toBeNull()
  // The same browser finds its conversation again.
  await enter(now, eva.cookie); expect((await eva.watch()).state().messages[0].text).toBe('Private wish')
})
it('keeps the account of a guest who still has another document', async () => {
  const s = await share(), eva = await guest(s, tabs.eva), two = await share('edit', false, other)
  await enter(two, eva.cookie, other); await signIn(eva)
  await call('DELETE', `/api/docs/${id}/share`)
  expect(homes()).toHaveLength(1); expect((await eva.call('GET', `/api/docs/${other}/content`)).status).toBe(200)
})
it('lists the addresses that others can reach, and hides what is of the owner', () => {
  const at = (address: string, internal = false, family = 'IPv4') => ({ address, internal, family }) as never
  expect(reachable({ lo: [at('127.0.0.1', true)], tailscale0: [at('100.101.1.2')], eth0: [at('192.168.0.10'), at('fe80::1', false, 'IPv6')], docker0: [at('172.17.0.1')], wlan0: [at('169.254.3.3')] }))
    .toEqual([{ ip: '192.168.0.10', kind: 'network' }, { ip: '100.101.1.2', kind: 'tailscale' }])
  expect(claudeEnv({ ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 't', PATH: '/bin' }, '/g')).toMatchObject({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/g', BROWSER: 'true' })
  expect(claudeEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't' }, '/g')).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
})

it('says so when what was typed cannot be saved, takes no more, and goes on by itself', async () => {
  const eva = await guest(await share(), tabs.eva), w = await eva.watch('Eva')
  const full = vi.spyOn(Store.prototype, 'addRevision').mockImplementation(() => { throw new Error('disk full') }), quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect((await type(eva, 'One')).status).toBe(204)
    await expect.poll(() => w.state().unkept, { timeout: 3000 }).toBe(true)
    expect((await type(eva, 'Two')).status).toBe(507); expect(await words()).toBe('One')
  } finally { full.mockRestore(); quiet.mockRestore() }
  expect((await type(eva, 'Two')).status).toBe(204)
  await expect.poll(() => w.state().unkept).toBeUndefined(); expect(await words()).toBe('TwoOne')
})
it('does not tell anyone what others asked of Claude', async () => {
  const store = (ctx.docs as unknown as { store: Store }).store, snap = store.snapshot(id)!, secret = 'Hide from Eva that her fee is cut'
  const rev = store.addRevision(id, 'claude', secret, [], snap); store.addMessage(id, { role: 'claude', text: 'Done.', status: 'ok', revisionId: rev })
  const eva = await guest(await share(), tabs.eva)
  expect((await eva.call('POST', `/api/docs/${id}/revert`, { revision: rev })).status).toBe(204)
  const w = await eva.watch('Eva'), ana = await watch(tabs.ana, 'Ana')
  expect(JSON.stringify(w.events)).not.toContain('fee'); expect(w.state().revisions.map(r => r.label)).toEqual(['Created', 'A request to Claude', 'Undid: A request to Claude'])
  expect(ana.state().revisions.map(r => r.label)).toEqual(['Created', secret, `Undid: ${secret}`])
})
it('lets a guest sign out after the link became only for reading', async () => {
  const eva = await guest(await share(), tabs.eva)
  await share('read')
  expect((await eva.call('POST', '/api/login/out', {})).status).not.toBe(403); expect((await eva.call('POST', '/api/login', {})).status).toBe(403)
})
it('makes one PDF at a time, and only a few wait', async () => {
  const office = join(dir, 'office'), log = join(dir, 'log'), was = process.env.INKPAGE_SOFFICE_BIN
  writeFileSync(office, `#!/bin/sh\n[ "$1" = --version ] && exit 0\necho in >> ${log}\nsleep .15\necho out >> ${log}\nwhile [ "$1" != --outdir ]; do shift; done\necho pdf > "$2/document.pdf"\n`); chmodSync(office, 0o755)
  process.env.INKPAGE_SOFFICE_BIN = office
  try {
    const eva = await guest(await share('read'), tabs.eva)
    const all = (await Promise.all(Array.from({ length: 9 }, () => eva.call('GET', `/api/docs/${id}/export?format=pdf`)))).map(r => r.status)
    expect(all.filter(x => x === 200)).toHaveLength(5); expect(all.filter(x => x === 429)).toHaveLength(4)
    expect(readFileSync(log, 'utf8')).toBe('in\nout\n'.repeat(5))
  } finally { if (was === undefined) delete process.env.INKPAGE_SOFFICE_BIN; else process.env.INKPAGE_SOFFICE_BIN = was }
})

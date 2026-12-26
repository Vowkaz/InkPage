import Database from 'better-sqlite3'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Account } from '../shared/types.ts'
import { accept, add, agent, base, call, cookieOf, ctx, dir, held, id, member, PASSWORD, revisions, signIn, team, watch, write } from './team-kit.ts'

it('changes nothing while team mode is off, and no account can be prepared', async () => {
  expect(await (await call('GET', '/api/session')).json()).toEqual({ team: false, account: null })
  expect((await call('GET', '/api/docs')).status).toBe(200)
  for (const [method, url, body] of [['POST', '/api/session', { name: 'Ana', password: PASSWORD }], ['POST', '/api/invite', { code: 'x'.repeat(43), password: PASSWORD }],
    ['GET', '/api/accounts'], ['POST', '/api/accounts', { name: 'Eva', kind: 'person', admin: true }], ['DELETE', '/api/accounts/1'], ['POST', '/api/accounts/1/renew', {}],
    ['PUT', '/api/session/password', { old: PASSWORD, password: PASSWORD }]] as [string, string, object?][]) expect((await call(method, url, body)).status, `${method} ${url}`).toBe(404)
  expect(ctx.accounts.list()).toEqual([])
})

it('asks who it is on every route, also on this computer', async () => {
  await team()
  const free = ['GET /api/session', 'POST /api/session', 'POST /api/invite', 'POST /api/link']
  const routes = ctx.routes.filter(r => r.includes(' /api/') && !r.startsWith('HEAD') && !free.includes(r))
  expect(routes.length).toBeGreaterThan(35)
  for (const r of routes) {
    const [method, url] = r.split(' ') as [string, string]
    for (const headers of [{}, { cookie: 'inkpage_session=nope' }, { authorization: 'Bearer nope' }, { 'x-inkpage-tab': 'a'.repeat(32) }] as Record<string, string>[]) {
      expect((await call(method, url.replace(':id', `${id}`), undefined, headers)).status, r).toBe(401)
    }
  }
  expect(await (await call('GET', '/api/session')).json()).toEqual({ team: true, account: null })
})

it('leaves to administrators whatever is not on the list of the others', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const closed: [string, string, object?][] = [
    ['DELETE', `/api/docs/${id}`],
    ['GET', `/api/docs/${id}/share`], ['PUT', `/api/docs/${id}/share`, { role: 'edit' }], ['GET', '/api/accounts'], ['POST', '/api/accounts', { name: 'Eva', kind: 'person', admin: true }], ['DELETE', `/api/accounts/${bia.id}`], ['POST', `/api/accounts/${bia.id}/renew`, {}],
  ]
  const asks: [string, string, object?][] = [['POST', `/api/docs/${id}/messages`, { text: 'x' }], 
    ['POST', `/api/docs/${id}/cancel`, {}], ['POST', '/api/login', {}], ['POST', '/api/login/code', { code: 'x' }], ['DELETE', '/api/login'], ['POST', '/api/login/out', {}]]
  for (const [method, url, body] of asks) expect((await call(method, url, body, bot.headers)).status, `${method} ${url}`).toBe(403)
  for (const who of [bia, bot]) {
    for (const [method, url, body] of closed) expect((await call(method, url, body, who.headers)).status, `${method} ${url}`).toBe(403)
    expect((await call('GET', '/api/docs', undefined, who.headers)).status).toBe(200)
    expect((await write(who.headers)).status).toBe(204)
    expect(await (await call('GET', '/api/login', undefined, who.headers)).json()).toEqual(who === bot ? { status: 'ready', local: false, signIn: 'none' } : { status: 'signed-out', local: false, own: true, signIn: 'none' })
  }
  expect((await call('POST', `/api/docs/${id}/messages`, { text: 'hi' }, ana)).status).toBe(202)
  await ctx.docs.settled(id)
  expect((await ctx.docs.state(id, { chat: 'account-1', role: () => 'manage' })).messages[0]!.text).toBe('hi')
})

it('takes the author from the account, whatever the request claims', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const tab = 'a'.repeat(32), w = await watch(ana, { tab, key: 'b'.repeat(32), name: 'Boss' })
  const you = w.events.find(e => e.type === 'you')!
  expect(w.events.findLast(e => e.type === 'people')).toMatchObject({ people: [{ name: 'Ana' }] })
  await write({ ...bia.headers, 'x-inkpage-tab': tab })
  await write({ ...bot.headers, ...ana }, '2')
  await write(ana, '3')
  expect((await revisions()).slice(1).flatMap(r => r.authors)).toEqual([{ id: `account-${bia.id}`, name: 'Bia' }, { id: `account-${bot.id}`, name: 'Sales' }, { id: you.id, name: 'Ana' }])
  await call('POST', `/api/docs/${id}/presence`, { name: 'Bia took it' }, { ...bia.headers, 'x-inkpage-tab': tab })
  await call('POST', `/api/docs/${id}/presence`, { name: 'Boss', at: { part: 'body', from: 1, to: 1 } }, { ...ana, 'x-inkpage-tab': tab })
  await expect.poll(() => w.events.findLast(e => e.type === 'people')).toMatchObject({ people: expect.arrayContaining([expect.objectContaining({ name: 'Ana', at: expect.anything() })]) })
  expect(JSON.stringify(w.events)).not.toMatch(/Boss|took it/)
})

it('takes an invitation once, and not after it expires', async () => {
  const ana = await team()
  const { invite } = await add(ana, { name: 'Bia', kind: 'person' })
  expect((await accept(invite, 'short')).status).toBe(400)
  const both = await Promise.all([accept(invite), accept(invite, 'another long password')])
  expect(both.map(r => r.status).sort()).toEqual([200, 404])
  expect((await accept(invite)).status).toBe(404)
  const late = await add(ana, { name: 'Caio', kind: 'person' })
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 73 * 3_600_000 })
  expect((await accept(late.invite)).status).toBe(404)
  expect((await signIn('Caio')).status).toBe(401)
})

it('signs in and out, and changing the password ends the other sessions', async () => {
  const first = await team()
  const res = await signIn(' ANA ')
  expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ team: true, account: { name: 'Ana', admin: true } })
  expect(res.headers.get('set-cookie')).toMatch(/; HttpOnly; SameSite=Strict/); expect(res.headers.get('set-cookie')).not.toContain('Secure')
  const second = cookieOf(res), mine = (h: Record<string, string>) => call('GET', '/api/docs', undefined, h).then(r => r.status)
  expect((await call('PUT', '/api/session/password', { old: 'wrong wrong wrong', password: 'a brand new password' }, second)).status).toBe(403)
  expect((await call('PUT', '/api/session/password', { old: PASSWORD, password: 'a brand new password' }, second)).status).toBe(204)
  expect([await mine(first), await mine(second)]).toEqual([401, 200])
  expect((await signIn('Ana')).status).toBe(401)
  expect((await call('DELETE', '/api/session', undefined, second)).status).toBe(204)
  expect(await mine(second)).toBe(401)
  const third = cookieOf(await signIn('Ana', 'a brand new password'))
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 86_400_000 })
  expect(await mine(third)).toBe(401)
})

it('marks the cookie as secure when the page came encrypted', async () => {
  await team()
  const { host } = new URL(base)
  expect((await signIn('Ana', PASSWORD, { origin: `https://${host}` })).headers.get('set-cookie')).toMatch(/; Secure/)
})

it('stops guessing, also when the guesses come at once, and says the same for names that do not exist', async () => {
  const ana = await team()
  for (const name of ['Ana', 'Nobody']) {
    const all = await Promise.all(Array.from({ length: 14 }, () => signIn(name, 'wrong wrong wrong')))
    expect(all.map(r => r.status).sort(), name).toEqual([...Array(10).fill(401), ...Array(4).fill(429)])
  }
  expect((await signIn('Ana')).status).toBe(429)
  expect((await call('GET', '/api/docs', undefined, ana)).status).toBe(200)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 })
  expect((await signIn('Ana')).status).toBe(200)
})

it('cancels access at once, and a renewed key replaces the old one', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const w = await watch(bia.headers), seen = w.events.length
  expect((await call('DELETE', `/api/accounts/${bia.id}`, undefined, ana)).status).toBe(204)
  await write(ana, 'secret')
  await expect.poll(() => w.closed).toBe(true)
  expect(w.events.slice(seen)).toEqual([{ type: 'gone' }])
  expect((await write(bia.headers)).status).toBe(401); expect((await signIn('Bia')).status).toBe(401)
  const { key } = await (await call('POST', `/api/accounts/${bot.id}/renew`, {}, ana)).json()
  expect((await write(bot.headers)).status).toBe(401); expect((await write({ authorization: `Bearer ${key}` })).status).toBe(204)
  const { invite } = await (await call('POST', `/api/accounts/${bia.id}/renew`, {}, ana)).json()
  expect((await accept(invite)).status).toBe(200)
})

it('refuses what was still arriving when access ended or the mode changed', async () => {
  const ana = await team(), bia = await member(ana), bot = await agent(ana)
  const cancel = (who: number) => () => call('DELETE', `/api/accounts/${who}`, undefined, ana)
  expect(await held(bia.headers, cancel(bia.id))).toBe(401)
  const form = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.docx"\r\n\r\na,b\r\n--x--\r\n'
  expect(await held({ ...bot.headers, 'content-type': 'multipart/form-data; boundary=x' }, cancel(bot.id), 'POST', '/api/import', form)).toBe(401)
  ctx.accounts.turnOff()
  expect(await held({}, async () => { ctx.accounts.turnOn() })).toBe(401)
  expect(await revisions()).toHaveLength(1); expect(ctx.docs.store.docs()).toHaveLength(1)
})

it('stops what a cancelled administrator had asked Claude', async () => {
  const ana = await team(), eva = await add(ana, { name: 'Eva', kind: 'person', admin: true }), her = cookieOf(await accept(eva.invite))
  await call('POST', '/api/login', {}, her); await call('POST', '/api/login/code', { code: 'good#code' }, her)
  await call('POST', `/api/docs/${id}/messages`, { text: 'hi' }, her)
  await call('DELETE', `/api/accounts/${eva.id}`, undefined, ana)
  await ctx.docs.settled(id)
  expect((await ctx.docs.state(id, { chat: `account-${eva.id}`, role: () => 'manage' })).messages.at(-1)).toMatchObject({ status: 'cancelled' })
})

it('does not let guesses from one address keep someone out at another', async () => {
  await team()
  const from = (address: string, password: string, name = 'Ana') => ctx.accounts.signIn(name, password, address).then(() => 200, e => e.status)
  await Promise.all(Array.from({ length: 10 }, () => from('10.0.0.1', 'wrong wrong wrong')))
  expect(await from('10.0.0.1', PASSWORD)).toBe(429); expect(await from('10.0.0.2', PASSWORD)).toBe(200)
  // One address, many names.
  const many = await Promise.all(Array.from({ length: 32 }, (_, i) => from('10.0.0.3', 'wrong wrong wrong', `n${i}`)))
  expect(many.filter(s => s === 429)).toHaveLength(2)
}, 20_000)

it('only believes the address of a proxy when told that there is one', async () => {
  await team()
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => signIn('Ana', 'wrong wrong wrong', { 'x-forwarded-for': `10.0.0.${i}`, 'x-forwarded-proto': 'https' })))
  expect(all.filter(r => r.status === 429)).toHaveLength(2)
})

it('forgets a first administrator typed wrong', async () => {
  const wrong = ctx.accounts.turnOn('Anna')!.invite
  await team()
  expect((await accept(wrong)).status).toBe(404)
  expect(ctx.accounts.list()).toMatchObject([{ name: 'Anna', admin: false }, { name: 'Ana', admin: true }])
})

it('keeps one administrator, and one account for each name', async () => {
  const ana = await team()
  const list = await (await call('GET', '/api/accounts', undefined, ana)).json() as Account[]
  expect((await call('DELETE', `/api/accounts/${list[0]!.id}`, undefined, ana)).status).toBe(409)
  // Invited, but not in yet.
  await add(ana, { name: 'Eva', kind: 'person', admin: true })
  expect((await call('DELETE', `/api/accounts/${list[0]!.id}`, undefined, ana)).status).toBe(409)
  expect((await call('POST', '/api/accounts', { name: 'aNA', kind: 'agent' }, ana)).status).toBe(409)
  expect((await call('POST', '/api/accounts', { name: ' \u200b ', kind: 'agent' }, ana)).status).toBe(400)
  expect((await call('POST', '/api/accounts', { name: 'Robot', kind: 'agent', admin: true }, ana)).status).toBe(400)
  expect((await call('DELETE', '/api/accounts/999', undefined, ana)).status).toBe(404)
})

it('keeps no password, code or key in the database', async () => {
  const ana = await team(), bot = await agent(ana), late = await add(ana, { name: 'Bia', kind: 'person' })
  const db = new Database(join(dir, 'inkpage.db'), { readonly: true })
  const all = JSON.stringify(['accounts', 'invites', 'sessions'].map(t => db.prepare(`SELECT * FROM ${t}`).all()))
  db.close()
  for (const secret of [PASSWORD, bot.key, late.invite, ana.cookie!.split('=')[1]!]) expect(all).not.toContain(secret)
  expect(await (await call('GET', '/api/accounts', undefined, ana)).text()).not.toMatch(/scrypt|secret/)
})

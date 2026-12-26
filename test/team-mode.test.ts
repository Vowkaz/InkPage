import { execFile } from 'node:child_process'
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import type { LogEntry, ShareState } from '../shared/types.ts'
import { accept, agent, call, cookieOf, ctx, dir, id, member, PASSWORD, signIn, team, watch, write } from './team-kit.ts'

/** What an old link still gets: nothing, or no answer at all once the door is closed. */
const knock = (url: string, headers: Record<string, string>, at: string) => call('GET', url, undefined, headers, at).then(r => r.status, () => 0)

it('does not bring an old shared link back when team mode ends', async () => {
  const s = await (await call('PUT', `/api/docs/${id}/share`, { role: 'edit' })).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${id}/${s.key}`, undefined, {}, door))
  ctx.accounts.turnOn('Ana'); ctx.accounts.turnOff()
  expect([0, 401]).toContain(await knock(`/api/docs/${id}/content`, guest, door))
  expect([0, 404]).toContain(await knock(`/join/${id}/${s.key}`, {}, door))
  expect(await (await call('GET', `/api/docs/${id}/share`)).json()).toEqual({ on: false })
  const now = await (await call('PUT', `/api/docs/${id}/share`, { role: 'edit' })).json() as ShareState & { on: true }
  expect((await call('GET', `/join/${id}/${now.key}`, undefined, {}, `http://127.0.0.1:${now.port}`)).status).toBe(303)
})

it('turns on and off from the page, with a password', async () => {
  const on = (name: string, password = PASSWORD, headers = {}) => call('POST', '/api/team', { name, password }, headers)
  const off = (headers: Record<string, string>, password = PASSWORD) => call('POST', '/api/team/off', { password }, headers)
  expect(await (await call('GET', '/api/team')).json()).toEqual({ known: false })
  expect((await off({})).status).toBe(404)
  expect((await on('Ana', 'short')).status).toBe(400); expect((await on(' ')).status).toBe(400)
  // Not at this computer.
  expect((await on('Ana', PASSWORD, { 'x-forwarded-for': '10.0.0.1' })).status).toBe(403)
  expect(ctx.accounts.on()).toBe(false); expect(ctx.accounts.list()).toEqual([])

  const res = await on('Ana'), ana = cookieOf(res)
  expect(await res.json()).toMatchObject({ team: true, account: { name: 'Ana', admin: true } })
  expect(statSync(join(dir, 'inkpage.db')).mode & 0o777).toBe(0o600)
  expect((await call('GET', '/api/docs')).status).toBe(401); expect((await call('GET', '/api/docs', undefined, ana)).status).toBe(200)
  expect((await on('Eva', PASSWORD, ana)).status).toBe(409)

  const bia = await member(ana), bot = await agent(ana)
  expect((await off({})).status).toBe(401); expect((await off(bia.headers)).status).toBe(403); expect((await off(bot.headers)).status).toBe(403)
  expect((await off(ana, 'wrong wrong wrong')).status).toBe(403); expect((await off({ ...ana, 'x-forwarded-for': '10.0.0.1', 'x-forwarded-proto': 'https' })).status).toBe(403)
  expect(ctx.accounts.on()).toBe(true)
  expect(await (await off(ana)).json()).toEqual({ team: false, account: null })
  expect((await call('GET', '/api/docs')).status).toBe(200)

  // With a team from before, only one of its administrators turns it on again.
  expect(await (await call('GET', '/api/team')).json()).toEqual({ known: true })
  for (const [name, password] of [['Eva', PASSWORD], ['Bia', PASSWORD], ['Ana', 'wrong wrong wrong']] as const) expect((await on(name, password)).status, name).toBe(401)
  expect(ctx.accounts.on()).toBe(false); expect(ctx.accounts.list()).toHaveLength(3)
  const again = cookieOf(await on('ana'))
  const log = await (await call('GET', '/api/log', undefined, again)).json() as LogEntry[]
  expect(log.at(-1)).toMatchObject({ event: 'account-added', who: { name: 'Ana' }, subject: 'Ana' })
  expect(log.filter(e => e.event.startsWith('team-')).map(e => [e.event, e.who?.name])).toEqual([['team-on', 'Ana'], ['team-off', 'Ana'], ['team-on', 'Ana']])
}, 20_000)

it('ends the shared link when the page turns team mode on, and no guest can', async () => {
  const s = await (await call('PUT', `/api/docs/${id}/share`, { role: 'edit' })).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${id}/${s.key}`, undefined, {}, door))
  expect((await call('GET', '/api/team', undefined, guest, door)).status).toBe(403)
  expect((await call('POST', '/api/team', { name: 'Eva', password: PASSWORD }, guest, door)).status).toBe(403)
  expect((await call('POST', '/api/team', { name: 'Ana', password: PASSWORD })).status).toBe(200)
  expect(ctx.docs.store.hasLinks()).toBe(false)
})

it('closes the shared link and whoever was in when team mode starts', async () => {
  const s = await (await call('PUT', `/api/docs/${id}/share`, { role: 'edit' })).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${id}/${s.key}`, undefined, {}, door))
  const inside = await watch(guest, {}, door), here = await watch({})
  const ana = await team()
  await write(ana)
  await expect.poll(() => [inside.closed, here.closed]).toEqual([true, true])
  expect([0, 401]).toContain(await knock(`/api/docs/${id}/content`, guest, door))
  expect([0, 401]).toContain(await knock('/api/docs', ana, door))
  expect((await call('PUT', `/api/docs/${id}/share`, { role: 'edit' }, ana)).status).toBe(403)
})

it('is turned on and off by a command on the computer', async () => {
  const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, ['--import', 'tsx', 'server/team.ts', ...args], { env: { ...process.env, INKPAGE_DATA: dir } })).stdout
  const code = (out: string) => /^ {2}(\S{43})$/m.exec(out)![1]!
  await expect(run('on')).rejects.toThrow(/name/)
  const first = code(await run('on', 'Ana'))
  expect(statSync(join(dir, 'inkpage.db')).mode & 0o077).toBe(0)
  expect((await call('GET', '/api/docs')).status).toBe(401)
  const ana = cookieOf(await accept(first))
  // For who forgot the password.
  const again = code(await run('invite', 'ana'))
  expect((await accept(again, 'a brand new password')).status).toBe(200)
  expect((await call('GET', '/api/docs', undefined, ana)).status).toBe(401)
  await run('off')
  expect((await call('GET', '/api/docs')).status).toBe(200)
  expect(await run('on')).not.toMatch(/^ {2}\S{43}$/m)
  expect((await signIn('Ana', 'a brand new password')).status).toBe(200)
}, 30_000)

it('ends what a guest was doing, and erases their Claude account, when the command turns team mode on', async () => {
  process.env.FAKE_LOG = join(dir, 'log'); process.env.FAKE_REPLIES = join(dir, 'replies'); writeFileSync(join(dir, 'replies'), JSON.stringify([{ hang: true }]))
  const s = await (await call('PUT', `/api/docs/${id}/share`, { role: 'edit' })).json() as ShareState & { on: true }, door = `http://127.0.0.1:${s.port}`
  const guest = cookieOf(await call('GET', `/join/${id}/${s.key}`, undefined, {}, door))
  await call('POST', '/api/login', {}, guest, door); await call('POST', '/api/login/code', { code: 'good#code' }, guest, door)
  expect((await call('POST', `/api/docs/${id}/messages`, { text: 'slow' }, guest, door)).status).toBe(202)
  expect(readdirSync(join(dir, 'guests'))).toHaveLength(1)
  await team()
  await expect.poll(async () => [(await ctx.docs.state(id)).turn, readdirSync(join(dir, 'guests')).length, await knock('/', {}, door)]).toEqual([null, 0, 0])
})

import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { existsSync, mkdirSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { Account, LinkRole, LogEvent, Node, Role, ServerEvent, SessionState } from '../shared/types.ts'
import { covers } from './access.ts'
import { type Accounts, accountId, authorOf, cleanName, sessionCookie, sessionOf } from './accounts.ts'
import { loginStatus, logOut } from './claude.ts'
import { Docs, UserError, type Viewer } from './docs.ts'
import { type OwnClaude, OwnClaudes } from './own-claude.ts'
import { SignIn } from './login.ts'
import { hasPdf, toPdf } from './pdf.ts'
import { Share } from './share.ts'
import { Store } from './store.ts'

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/
/** The page only loads what this server gives, and no other page can put it in a frame to steal clicks. */
const POLICY = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
const Id = z.object({ id: z.coerce.number().int() })
const Name = z.object({ name: z.string().trim().min(1).max(120) })
const AskBody = z.object({
  text: z.string().trim().min(1).max(50_000),
  model: z.enum(['sonnet', 'opus', 'haiku']).default('sonnet'),
  selection: z.object({ blocks: z.array(z.string().max(60)).max(20_000), text: z.string().max(2_000_000) }).optional(),
  web: z.boolean().default(false),
})
// Only its outline: the schema of the document checks the rest.
const Root = z.object({ type: z.literal('doc'), content: z.array(z.any()).min(1) }).transform(v => v as Node)
const SaveBody = z.object({ version: z.number().int(), by: z.string().max(60), body: Root, header: Root.nullable(), footer: Root.nullable() })
const PartName = z.enum(['body', 'header', 'footer'])
const StepsBody = z.object({ epoch: z.string().max(60), part: PartName, version: z.number().int().min(0), client: z.string().min(1).max(60).refine(c => c !== 'server'), steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20_000) })
const At = z.union([z.literal('none').transform(() => null), z.coerce.number().int().min(0)])
const SinceQuery = z.object({ epoch: z.string().max(60), body: At, header: At, footer: At })

/** A secret that a page makes for itself. */
const Secret = z.string().regex(/^[0-9a-f]{32}$/)
const PersonName = z.string().max(200).transform(cleanName)
const Watcher = z.object({ tab: Secret, key: Secret, name: PersonName })
const Spot = z.number().int().min(0)

/** What someone who came by a link can do, and what the link must allow for it. Anything new stays closed to them until it is listed here. */
const GUEST_ROUTES = new Map<string, LinkRole>([
  ...['GET /api/session', 'GET /api/login', 'GET /api/pdf', ...['GET content', 'GET media', 'GET export', 'GET steps', 'GET events', 'POST presence'].map(x => x.replace(' ', ' /api/docs/:id/')),
    // Whoever signed in while they could edit can still sign out.
    'DELETE /api/login', 'POST /api/login/out'].map(x => [x, 'read'] as const),
  // With their own Claude account, never the owner's.
  ...['POST /api/login', 'POST /api/login/code', ...['steps', 'part', 'media', 'messages', 'cancel', 'revert'].map(x => `POST /api/docs/:id/${x}`)].map(x => [x, 'edit'] as const),
])
/** What does not need an account in team mode, because it is how people come in. */
const NO_ACCOUNT = new Set(['GET /api/session', 'POST /api/session', 'POST /api/invite', 'POST /api/link'])
/** What an account that is not of an administrator can do in team mode. Anything new stays closed to it until it is listed here. */
const MEMBER_ROUTES = new Set(['DELETE /api/session', 'PUT /api/session/password', 'GET /api/login', 'POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out',
  'GET /api/docs', 'POST /api/docs', 'POST /api/import', 'GET /api/pdf'])
/** Asking Claude, with an account of one's own. An agent has none. */
const PEOPLE_ONLY = new Set(['POST /api/login', 'POST /api/login/code', 'DELETE /api/login', 'POST /api/login/out', 'POST /api/docs/:id/messages', 'POST /api/docs/:id/cancel'])
/** The same for a document, with the role that each needs in it. */
const DOC_ROUTES = new Map<string, Role>([
  ...['GET /content', 'GET /media', 'GET /export', 'GET /steps', 'GET /events', 'POST /presence'].map(x => [x, 'read'] as const),
  ...['PATCH ', 'PUT /content', ...['steps', 'part', 'media', 'messages', 'cancel', 'revert'].map(x => `POST /${x}`)].map(x => [x, 'edit'] as const),
  ...['GET /access', 'PUT /access', 'PUT /link'].map(x => [x, 'manage'] as const),
].map(([x, role]) => [x.replace(' ', ' /api/docs/:id'), role]))
/** These show nothing of what is inside, so they do not count as opening it. */
const OUTSIDE = new Set(['PATCH /api/docs/:id', 'DELETE /api/docs/:id', 'GET /api/docs/:id/access', 'PUT /api/docs/:id/access', 'PUT /api/docs/:id/link'])
/** The log has one line for each account and document in this time, however much is read. */
const OPENING = 3_600_000
const routeOf = (req: FastifyRequest) => `${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url ?? ''}`
const Password = z.string().max(200)
const AccountBody = z.object({ name: PersonName.refine(Boolean), kind: z.enum(['person', 'agent']), admin: z.boolean().default(false) }).refine(x => x.kind === 'person' || !x.admin)
const DEAD_LINK = 'This link no longer works. Ask for a new one.'

// One line, because it goes to a program that reads line by line.
const Code = z.object({ code: z.string().trim().regex(/^[\x21-\x7e]{1,2000}$/) })
const readCode = (body: unknown) => { const x = Code.safeParse(body); if (!x.success) throw new UserError('That is not a sign-in code. Copy it again from the Claude page.'); return x.data.code }

const LOOPBACK = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/
const isProxied = (req: FastifyRequest) => ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'via'].some(h => h in req.headers)
/** Whether passwords and keys could be read on the way: from another computer, unless a proxy here says that they came encrypted. */
const isExposed = (req: FastifyRequest) => !LOOPBACK.test(req.socket.remoteAddress ?? '')
  || ((isProxied(req) || !LOCAL.test(req.headers.host ?? '')) && req.headers['x-forwarded-proto'] !== 'https')

/** Whether the person is at the computer that runs the app, and not on the network or behind a proxy. */
const isHere = (req: FastifyRequest) => LOCAL.test(req.headers.host ?? '') && LOOPBACK.test(req.socket.remoteAddress ?? '') && !isProxied(req)

/** `allowed` are the other names or addresses this server may be reached by, without the port. `sharePort` is where others come in while a document is shared.
 * With `proxied`, a proxy on this computer says whose each request is. */
export async function buildApp(dataDir: string, allowed: string[] = [], sharePort = 0, proxied = false): Promise<{ app: FastifyInstance; docs: Docs; accounts: Accounts; routes: string[] }> {
  const cwd = join(resolve(dataDir), 'claude')
  // Only for the person: other accounts of the computer have no business in the documents.
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const store = new Store(join(resolve(dataDir), 'inkpage.db'))
  const { accounts, access, log } = store
  const app = Fastify({ bodyLimit: 60 * 1024 * 1024, forceCloseConnections: true })
  const routes: string[] = []
  app.addHook('onRoute', r => { for (const m of [r.method].flat()) routes.push(`${m} ${r.url}`) })
  const docs = new Docs(store, cwd)
  const signIn = new SignIn(cwd)
  const guests = new OwnClaudes(join(resolve(dataDir), 'guests'), cwd), members = new OwnClaudes(join(resolve(dataDir), 'accounts'), cwd)
  /** Every page that follows a document. Each looks again at what it can do when a link changes. */
  const streams = new Set<() => void>()
  const share = new Share((req, res) => app.routing(req, res), sharePort, store, () => { for (const check of [...streams]) check() })
  /** Which guest is behind each request that came by a link. */
  const guestIds = new WeakMap<FastifyRequest, string>()
  /** The account of a request in team mode. A key counts over a cookie, and a wrong one is not ignored. */
  const account = (req: FastifyRequest): Account | null => {
    const { authorization, cookie } = req.headers
    if (authorization !== undefined) return accounts.byKey(/^Bearer (\S+)$/i.exec(authorization)?.[1] ?? '')
    return accounts.bySession(sessionOf(cookie))
  }
  /** Who each request was let in as, in team mode, and in which era of it. */
  const entered = new WeakMap<FastifyRequest, Account>(), eras = new WeakMap<FastifyRequest, number>()
  /** Whether the request could still come in as it did. A body or a stream can last much longer than the access. */
  const still = (req: FastifyRequest) => {
    const was = entered.get(req), now = was && account(req)
    return accounts.era() === eras.get(req) && (!was || (now?.id === was.id && now.admin === was.admin))
  }
  /** Why an account cannot use a route, if so. */
  const denied = (req: FastifyRequest, who: Account): UserError | null => {
    const route = routeOf(req), needs = DOC_ROUTES.get(route)
    if (who.kind === 'agent' && PEOPLE_ONLY.has(route)) return new UserError('Only a person can ask Claude.', 403)
    if (who.admin || MEMBER_ROUTES.has(route) || NO_ACCOUNT.has(route)) return null
    if (!needs) return new UserError('Only an administrator can do that.', 403)
    const id = Id.safeParse(req.params), role = id.success ? access.role(id.data.id, who) : null
    // The same as for one that does not exist, so that trying numbers tells nothing.
    if (!role) return new UserError('This document does not exist.', 404)
    return covers(role, needs) ? null : new UserError(needs === 'manage' ? 'Only who manages this document can do that.' : 'You can only read this document.', 403)
  }
  /** Whether the request is still allowed. Whoever reads an upload calls it again after. */
  const recheck = (req: FastifyRequest) => {
    const guest = guestIds.get(req), url = req.routeOptions.url ?? ''
    if (guest) return url.startsWith('/api/') ? allow(req, guest) : undefined
    if (!still(req)) throw new UserError('Sign in to InkPage first.', 401)
    const who = entered.get(req), no = who && denied(req, who)
    if (no) throw no
  }
  /** Writes down what an account did. Personal mode has no log. */
  const note = (req: FastifyRequest, event: LogEvent, more: { doc?: number; subject?: string; role?: Role | null } = {}) => {
    const who = entered.get(req)
    if (who) log.add(event, { ...more, who, doc: more.doc === undefined ? undefined : store.doc(more.doc) })
  }
  const opened = new Map<string, number>()
  const noteOpening = (req: FastifyRequest) => {
    const who = entered.get(req), id = Id.safeParse(req.params), now = Date.now()
    if (!who || req.method === 'HEAD' || !req.routeOptions.url?.startsWith('/api/docs/:id') || OUTSIDE.has(routeOf(req)) || !id.success || !store.doc(id.data.id)) return
    const key = `${who.id} ${id.data.id}`
    if (now - (opened.get(key) ?? -Infinity) < OPENING) return
    for (const [k, at] of opened) if (now - at >= OPENING) opened.delete(k)
    opened.set(key, now)
    note(req, 'opened', { doc: id.data.id })
  }
  /** Bad keys, by address: a program that keeps trying gets one line in the log. */
  const badKeys = new Map<string, number>()
  const noteBadKey = (from: string) => {
    const now = Date.now()
    for (const [k, at] of badKeys) if (now - at >= OPENING) badKeys.delete(k)
    if (badKeys.has(from)) return
    badKeys.set(from, now)
    log.add('key-failed', { address: from })
  }
  /** Behind a proxy on this computer, everyone has its address, and it says whose it was. */
  const address = (req: FastifyRequest) => {
    const from = req.socket.remoteAddress ?? '', last = [req.headers['x-forwarded-for'] ?? ''].flat().at(-1)!.split(',').at(-1)!.trim()
    return (proxied && LOOPBACK.test(from) && last.slice(0, 64)) || from
  }
  /** In team mode, a new document is of who made it. */
  const own = (req: FastifyRequest, id: number) => {
    const who = entered.get(req)
    if (who && !who.admin) access.set(id, who, who.kind === 'agent' ? 'edit' : 'manage')
    return { id }
  }
  const me = (req: FastifyRequest) => { const a = entered.get(req); return a && authorOf(a) }
  /** Whose conversation a request belongs to, if it is not the owner's. */
  const chatOf = (req: FastifyRequest) => { const who = entered.get(req); return guestIds.get(req) ?? (who && accountId(who.id)) }
  /** Everyone but the owner in personal mode asks with their own Claude account. */
  const claudesOf = (req: FastifyRequest) => (guestIds.has(req) ? guests : entered.get(req)?.kind === 'person' ? members : null)
  const claudeOf = (req: FastifyRequest): OwnClaude | undefined => claudesOf(req)?.get(chatOf(req)!)
  const signInOf = (req: FastifyRequest) => claudesOf(req)?.signIn(chatOf(req)!) ?? signIn
  const by = (req: FastifyRequest) => me(req) ?? docs.author(req.headers['x-inkpage-tab'])
  /** Whether whoever has this conversation can still change the document. */
  const canEdit = (doc: number, chat: string) => {
    if (!chat.startsWith('account-')) return store.guestRole(chat, doc) === 'edit'
    const who = accounts.on() && accounts.list().find(a => accountId(a.id) === chat && a.status === 'active'), role = who && access.role(doc, who)
    return !!role && covers(role, 'edit')
  }
  /** After an access changed or ended: nothing goes on for who lost it, and the Claude accounts of guests do not stay here. */
  const settle = async () => {
    for (const check of [...streams]) check()
    await share.update().catch((e: Error) => console.error(`Could not share again: ${e.message}`))
    await docs.cancelUnless(canEdit)
    await guests.forgetIf(id => !store.guestRole(id))
  }
  let era = accounts.era()
  app.addHook('preClose', async () => { await Promise.all([share.close(), docs.shutdown(), signIn.cancel(), guests.cancel(), members.cancel()]) })
  app.addHook('onListen', settle)
  app.addHook('onClose', async () => { store.close() })

  // Only the expected addresses, and only this app's own page: blocks other websites from reaching it.
  // A firewall does not replace this, because those requests come from the person's own browser.
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff' })
    const { origin, host = '' } = req.headers
    // The command that changes the mode is another process, so this is when the app finds out.
    if (accounts.era() !== era) { era = accounts.era(); void settle().catch(e => console.error(e)) }
    eras.set(req, era)
    if (share.isGuest(req.raw)) {
      const { here, guest } = share.known(req.raw)
      if (!here || (origin && origin !== `http://${host}`)) return reply.code(403).send({ error: 'Not allowed.' })
      const url = req.routeOptions.url ?? ''
      if (url === '/join/:id/:key') return
      if (!guest || !store.guestRole(guest)) return url.startsWith('/api/') ? reply.code(401).send({ error: DEAD_LINK }) : reply.code(401).type('text/plain; charset=utf-8').send(DEAD_LINK)
      guestIds.set(req, guest)
      if (url.startsWith('/api/')) allow(req, guest)
      else if (!['GET', 'HEAD'].includes(req.method)) return reply.code(403).send({ error: 'Not allowed.' })
      return
    }
    const known = LOCAL.test(host) || allowed.includes(host.replace(/:\d+$/, '').toLowerCase())
    if (!known || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) return reply.code(403).send({ error: 'Not allowed.' })
    // The page itself has nothing of anyone, and it is where people sign in.
    if (!accounts.on() || !req.routeOptions.url?.startsWith('/api/')) return
    reply.header('cache-control', 'no-store')
    if (isExposed(req)) throw new UserError('In team mode, other computers need HTTPS. Ask an administrator for the right address.', 403)
    const who = account(req)
    if (who) entered.set(req, who)
    if (!who && req.headers.authorization !== undefined) noteBadKey(address(req))
    if (NO_ACCOUNT.has(routeOf(req))) return
    if (!who) return reply.code(401).send({ error: 'Sign in to InkPage first.' })
    const no = denied(req, who)
    if (no) throw no
  })
  /** Throws unless the link of this guest allows the request. Another document is the same as none. */
  function allow(req: FastifyRequest, guest: string) {
    const { url = '' } = req.routeOptions, needs = GUEST_ROUTES.get(`${req.method === 'HEAD' ? 'GET' : req.method} ${url}`)
    const doc = url.startsWith('/api/docs/:id') ? Id.parse(req.params).id : null
    const role = store.guestRole(guest, doc)
    if (!role) throw new UserError('This document does not exist.', 404)
    if (!needs) throw new UserError('Only the owner of this InkPage can do that.', 403)
    if (needs === 'edit' && role !== 'edit') throw new UserError('This link only lets you read.', 403)
  }
  // Again once the body is here: the access may have ended meanwhile.
  app.addHook('preHandler', async req => { recheck(req); noteOpening(req) })
  app.addHook('onResponse', async req => { if (req.method !== 'GET' && /^\/api\/(session|invite|accounts|link)/.test(req.routeOptions.url ?? '')) for (const check of [...streams]) check() })
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'The request was not valid.' })
    const status = e instanceof UserError ? e.status : (e.statusCode ?? 500)
    const ours = e instanceof UserError
    if (status >= 500 && !ours) console.error(e)
    return reply.code(status).send({ error: status >= 500 && !ours ? 'Something went wrong in the app.' : e.message })
  })

  await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } })

  const state = (who: Account | null): SessionState => ({ team: accounts.on(), account: who })
  const teamOnly = async () => { if (!accounts.on()) throw new UserError('Team mode is off.', 404) }
  const enter = (req: FastifyRequest, reply: FastifyReply, token: string) => {
    const secure = !!req.headers.origin?.startsWith('https://') || req.headers['x-forwarded-proto'] === 'https'
    return reply.header('set-cookie', sessionCookie(token, secure))
  }
  app.get('/api/session', async (req): Promise<SessionState> => ({ ...state(entered.get(req) ?? null), ...(guestIds.has(req) && { guest: true }) }))
  app.post('/api/session', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ name: z.string().max(200), password: Password }).parse(req.body)
    const token = await accounts.signIn(b.name, b.password, address(req))
    enter(req, reply, token)
    return state(accounts.bySession(token))
  })
  app.delete('/api/session', { onRequest: teamOnly }, async (req, reply) => { if (accounts.signOut(sessionOf(req.headers.cookie))) note(req, 'signed-out'); return enter(req, reply, '').code(204).send() })
  app.put('/api/session/password', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ old: Password, password: Password }).parse(req.body)
    await accounts.changePassword(entered.get(req)!, b.old, b.password, address(req), sessionOf(req.headers.cookie))
    return reply.code(204).send()
  })
  app.post('/api/invite', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ code: z.string().max(200), password: Password }).parse(req.body)
    const token = await accounts.accept(b.code.trim(), b.password)
    enter(req, reply, token)
    return state(accounts.bySession(token))
  })
  app.get('/api/accounts', { onRequest: teamOnly }, async () => accounts.list())
  app.post('/api/accounts', { onRequest: teamOnly }, async req => {
    const b = AccountBody.parse(req.body), made = accounts.add(b.name, b.kind, b.admin)
    note(req, 'account-added', { subject: b.name, ...(b.admin && { role: 'manage' }) })
    return made
  })
  app.post('/api/accounts/:id/renew', { onRequest: teamOnly }, async req => { const made = accounts.renew(Id.parse(req.params).id); note(req, 'account-renewed', { subject: accounts.get(made.id).name }); return made })
  app.delete('/api/accounts/:id', { onRequest: teamOnly }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    accounts.cancel(id)
    note(req, 'account-cancelled', { subject: accounts.get(id).name })
    await settle()
    await members.forget(accountId(id))
    return reply.code(204).send()
  })
  app.get('/api/log', { onRequest: teamOnly }, async req => {
    const q = z.object({ before: z.coerce.number().int().default(Number.MAX_SAFE_INTEGER), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query)
    return log.list(q.before, q.limit)
  })
  /** The number of a document that exists. Administrators and the owner get here without anyone checking. */
  const real = (req: FastifyRequest) => { const { id } = Id.parse(req.params); if (!store.doc(id)) throw new UserError('This document does not exist.', 404); return id }
  app.get('/api/docs/:id/access', { onRequest: teamOnly }, async req => access.state(real(req), accounts.list()))
  app.put('/api/docs/:id/access', { onRequest: teamOnly }, async (req, reply) => {
    const doc = real(req), b = z.object({ account: z.union([z.literal('team'), z.number().int().min(1)]), role: z.enum(['read', 'edit', 'manage']).nullable() }).parse(req.body)
    const whom = b.account === 'team' ? 'team' : accounts.get(b.account)
    if (whom !== 'team' && whom.status === 'cancelled') throw new UserError('This account does not exist.', 404)
    if (access.set(doc, whom, b.role)) note(req, 'access', { doc, role: b.role, ...(whom !== 'team' && { subject: whom.name }) })
    await settle()
    return reply.code(204).send()
  })
  app.put('/api/docs/:id/link', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ role: z.enum(['read', 'edit']).nullable(), renew: z.boolean().default(false) }).parse(req.body), doc = real(req)
    access.setLink(doc, b.role, b.renew)
    note(req, 'link', { doc, role: b.role })
    return reply.code(204).send()
  })
  /** Opens the document of a link to the account that is in, or to a new one. */
  app.post('/api/link', { onRequest: teamOnly }, async (req, reply) => {
    const b = z.object({ code: z.string().max(200), name: PersonName.optional(), password: Password.optional() }).parse(req.body), who = entered.get(req)
    if (who?.kind === 'agent') throw new UserError('Only a person can open a link.', 403)
    const follow = (who: Account) => { const { doc, gained } = access.follow(b.code, who); if (gained) log.add('linked', { who, doc: store.doc(doc) }); return doc }
    if (who) return { doc: follow(who), session: state(who) }
    let { doc } = access.follow(b.code)
    if (!b.name || b.password === undefined) throw new UserError('Sign in to InkPage first.', 401)
    const token = await accounts.join(b.name, b.password, who => {
      if (!still(req)) throw new UserError('Sign in to InkPage first.', 401)
      doc = follow(who)
    })
    enter(req, reply, token)
    return { doc, session: state(accounts.bySession(token)) }
  })

  // The mode changes only at this computer. On needs an administrator from before, if there is one, and off always needs the password again.
  const atHome = async (req: FastifyRequest) => { if (guestIds.has(req) || !isHere(req)) throw new UserError('Team mode only changes on the computer that runs InkPage.', 403) }
  app.get('/api/team', { onRequest: atHome }, async () => ({ known: accounts.hasAdmin() }))
  app.post('/api/team', { onRequest: atHome }, async (req, reply) => {
    const b = z.object({ name: PersonName.refine(Boolean), password: Password }).parse(req.body)
    const token = await accounts.turnOnAs(b.name, b.password, address(req))
    enter(req, reply, token)
    era = accounts.era()
    await settle()
    return state(accounts.bySession(token))
  })
  app.post('/api/team/off', { onRequest: [atHome, teamOnly] }, async (req, reply) => {
    const b = z.object({ password: Password }).parse(req.body)
    await accounts.turnOffAs(entered.get(req)!, b.password, address(req))
    enter(req, reply, '')
    era = accounts.era()
    await settle()
    return state(null)
  })
  app.get('/join/:id/:key', async (req, reply) => {
    const { id, key } = z.object({ id: z.coerce.number().int().catch(0), key: z.string() }).parse(req.params)
    const cookie = share.isGuest(req.raw) && share.enter(id, key, req.headers.cookie)
    if (!cookie) return reply.code(404).type('text/plain; charset=utf-8').send(DEAD_LINK)
    return reply.headers({ 'set-cookie': cookie, 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' }).redirect(`/#doc-${id}`, 303)
  })
  const owner = async (req: FastifyRequest) => {
    if (accounts.on()) throw new UserError('Sharing is off in team mode.', 403)
    if (guestIds.has(req) || !isHere(req)) throw new UserError('Sharing only works on the computer that runs InkPage.', 403)
  }
  app.get('/api/docs/:id/share', { onRequest: owner }, async req => share.state(real(req)))
  app.put('/api/docs/:id/share', { onRequest: owner }, async req => {
    const id = real(req), b = z.object({ role: z.enum(['read', 'edit']), renew: z.boolean().default(false) }).parse(req.body)
    await share.set(id, b.role, b.renew)
    await settle()
    return share.state(id)
  })
  app.delete('/api/docs/:id/share', { onRequest: owner }, async req => { const id = real(req); await share.end(id); await settle(); return share.state(id) })

  /** Each look is a process, so those that come together share one. */
  const looking = new Map<string, ReturnType<typeof loginStatus>>()
  const statusOf = (home = '') => {
    let s = looking.get(home)
    if (!s) looking.set(home, s = loginStatus(home || undefined).finally(() => looking.delete(home)))
    return s
  }
  app.get('/api/login', async req => {
    const mine = claudeOf(req)
    if (mine) {
      const now = signInOf(req).state()
      const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await statusOf(mine.home)
      return { status, local: false, own: true, ...now, ...(account && { account }) }
    }
    // An agent has no account of Claude, and is not told of the owner's.
    if (entered.has(req)) return { status: 'ready', local: false, signIn: 'none' }
    const local = isHere(req)
    const now = local ? signIn.state() : { signIn: 'none' }
    const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await statusOf()
    // Others on the network do not get to know whose account it is.
    return { status, local, ...now, ...(local && account && { account }) }
  })
  // Without team mode there is no sign-in to the app itself, so someone on the network could change whose Claude account it uses.
  // Everyone else only reaches their own.
  const here = async (req: FastifyRequest) => { if (!claudesOf(req) && !isHere(req)) throw new UserError('Signing in only works on the computer that runs InkPage.', 403) }
  app.post('/api/login', { onRequest: here }, async req => ({ url: await signInOf(req).start() }))
  app.post('/api/login/code', { onRequest: here }, async (req, reply) => { await signInOf(req).code(readCode(req.body)); return reply.code(204).send() })
  app.delete('/api/login', { onRequest: here }, async (req, reply) => { await signInOf(req).cancel(); return reply.code(204).send() })
  app.post('/api/login/out', { onRequest: here }, async (req, reply) => {
    await signInOf(req).cancel()
    if (!await logOut(claudeOf(req)?.home)) throw new UserError('Could not sign out. Run `claude auth logout` in a terminal.', 502)
    return reply.code(204).send()
  })
  app.get('/api/docs', async req => { const who = entered.get(req); return who ? store.docs().flatMap(d => { const role = access.role(d.id, who); return role ? [{ ...d, role }] : [] }) : store.docs() })
  app.post('/api/docs', async req => own(req, await docs.create(Name.parse(req.body).name, me(req))))
  app.patch('/api/docs/:id', async (req, reply) => {
    const { id } = Id.parse(req.params), { name } = Name.parse(req.body), old = store.doc(id)?.name
    await docs.rename(id, name)
    if (name !== old) note(req, 'renamed', { doc: id, subject: old })
    return reply.code(204).send()
  })
  app.delete('/api/docs/:id', async (req, reply) => {
    const { id } = Id.parse(req.params), doc = store.doc(id), who = entered.get(req)
    await docs.delete(id)
    if (who) log.add('deleted', { who, doc })
    await settle()
    return reply.code(204).send()
  })

  const readFile = async (req: FastifyRequest) => {
    const file = await req.file()
    if (!file) throw new UserError('No file was sent.')
    const data = await file.toBuffer().catch(e => { throw (e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE' ? new UserError('This file is too large.', 413) : e })
    recheck(req)
    return { name: file.filename.replace(/\s+/g, ' '), data }
  }
  app.post('/api/import', async req => {
    const file = await readFile(req)
    const { name, ext } = parse(file.name)
    if (ext.toLowerCase() !== '.docx') throw new UserError('Only .docx files can be opened.')
    return own(req, await docs.import(name.slice(0, 120).trim() || 'Imported', file.name, file.data, me(req)))
  })

  app.get('/api/docs/:id/content', async req => docs.content(Id.parse(req.params).id))
  app.put('/api/docs/:id/content', async req => ({ version: await docs.save(Id.parse(req.params).id, SaveBody.parse(req.body), by(req)) }))
  app.post('/api/docs/:id/steps', async (req, reply) => { await docs.steps(Id.parse(req.params).id, StepsBody.parse(req.body), by(req)); return reply.code(204).send() })
  app.get('/api/docs/:id/steps', async req => { const { epoch, ...at } = SinceQuery.parse(req.query); return { batches: await docs.stepsSince(Id.parse(req.params).id, epoch, at) } })
  app.post('/api/docs/:id/part', async (req, reply) => { await docs.addPart(Id.parse(req.params).id, z.object({ part: z.enum(['header', 'footer']) }).parse(req.body).part); return reply.code(204).send() })
  app.post('/api/docs/:id/media', async req => ({ media: await docs.addMedia(Id.parse(req.params).id, (await readFile(req)).data) }))
  app.get('/api/docs/:id/media', async (req, reply) => {
    const { data, mime } = await docs.media(Id.parse(req.params).id, z.object({ path: z.string().max(500) }).parse(req.query).path)
    // A drawing can carry scripts. Shown as an image it cannot run them, and opened by itself this stops it.
    return reply.type(mime).header('cache-control', entered.has(req) ? 'no-store' : 'private, max-age=3600').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").send(data)
  })

  app.get('/api/pdf', async () => ({ available: await hasPdf() }))
  app.get('/api/docs/:id/export', async (req, reply) => {
    const { format } = z.object({ format: z.enum(['docx', 'pdf']).default('docx') }).parse(req.query)
    const { id } = Id.parse(req.params), { name, data } = await docs.export(id)
    if (format === 'pdf' && !await hasPdf()) throw new UserError('PDFs need LibreOffice, which was not found on this computer.', 501)
    const file = format === 'pdf' ? await toPdf(data) : data
    if (!file) throw new UserError('LibreOffice could not make the PDF.', 502)
    if (req.method !== 'HEAD') note(req, 'exported', { doc: id })
    reply.header('content-disposition', `attachment; filename="document.${format}"; filename*=UTF-8''${encodeURIComponent(`${name}.${format}`).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`)
    return reply.type(format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(file)
  })

  app.post('/api/docs/:id/messages', async (req, reply) => { await docs.ask(Id.parse(req.params).id, AskBody.parse(req.body), by(req), claudeOf(req)); return reply.code(202).send() })
  app.post('/api/docs/:id/cancel', async (req, reply) => { await docs.cancel(Id.parse(req.params).id, entered.get(req)?.admin ? null : chatOf(req) ?? null); return reply.code(202).send() })
  app.post('/api/docs/:id/revert', async (req, reply) => {
    await docs.revert(Id.parse(req.params).id, z.object({ revision: z.number().int() }).parse(req.body).revision, by(req))
    return reply.code(204).send()
  })

  app.post('/api/docs/:id/presence', async (req, reply) => {
    const { name, at } = z.object({ name: PersonName, at: z.object({ part: PartName, from: Spot, to: Spot }).optional() }).parse(req.body)
    await docs.presence(Id.parse(req.params).id, Secret.parse(req.headers['x-inkpage-tab']), name, at, me(req))
    return reply.code(204).send()
  })
  app.get('/api/docs/:id/events', async (req, reply) => {
    const { id } = Id.parse(req.params), guest = guestIds.get(req), account = entered.get(req)
    const who = (req.query as { tab?: string }).tab === undefined ? undefined : { ...Watcher.parse(req.query), account: me(req) }
    const viewer: Viewer = { chat: chatOf(req) ?? null, old: !!account?.admin, role: () => (account ? access.role(id, account) ?? 'read' : guest === undefined ? 'owner' : store.guestRole(guest, id) ?? 'read') }
    await docs.state(id)
    reply.hijack()
    const out = reply.raw
    out.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    /** Nothing more goes to who lost the access, not even what was already on its way. */
    const inside = () => store.isOpen && (guest === undefined ? still(req) && !(account && denied(req, account)) : !!store.guestRole(guest, id))
    const say = (e: ServerEvent) => { if (out.writableEnded) return; if (e.type === 'gone') out.end(`data: ${JSON.stringify(e)}\n\n`); else if (inside()) out.write(`data: ${JSON.stringify(e)}\n\n`); else out.destroy() }
    let role = viewer.role()
    const check = () => {
      if (!inside()) return say({ type: 'gone' })
      if (role !== viewer.role()) { role = viewer.role(); void docs.refresh(id).catch(() => {}) }
    }
    streams.add(check)
    const beat = setInterval(() => { check(); if (!out.writableEnded) out.write(': ping\n\n') }, 25_000)
    let stop = () => {}
    out.on('close', () => { streams.delete(check); clearInterval(beat); stop() })
    stop = await docs.watch(id, say, viewer, who)
    if (out.destroyed) stop()
  })

  const dist = resolve(import.meta.dirname, '../dist')
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist })
  else console.warn('The interface was not built, so there is no page to open. Run `npm run build` and start again.')
  return { app, docs, accounts, routes }
}

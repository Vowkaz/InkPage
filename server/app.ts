import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { existsSync, mkdirSync } from 'node:fs'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { Node } from '../shared/types.ts'
import { loginStatus, logOut } from './claude.ts'
import { Docs, UserError } from './docs.ts'
import { SignIn } from './login.ts'
import { hasPdf, toPdf } from './pdf.ts'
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

// One line, because it goes to a program that reads line by line.
const Code = z.object({ code: z.string().trim().regex(/^[\x21-\x7e]{1,2000}$/) })
const readCode = (body: unknown) => { const x = Code.safeParse(body); if (!x.success) throw new UserError('That is not a sign-in code. Copy it again from the Claude page.'); return x.data.code }

/** Whether the person is at the computer that runs the app, and not on the network or behind a proxy. */
function isHere(req: FastifyRequest): boolean {
  const { host = '' } = req.headers
  const proxied = ['forwarded', 'x-forwarded-for', 'x-real-ip', 'via'].some(h => h in req.headers)
  return LOCAL.test(host) && /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(req.socket.remoteAddress ?? '') && !proxied
}

/** `allowed` are the other names or addresses this server may be reached by, without the port. */
export async function buildApp(dataDir: string, allowed: string[] = []): Promise<{ app: FastifyInstance; docs: Docs }> {
  const cwd = join(resolve(dataDir), 'claude')
  // Only for the person: other accounts of the computer have no business in the documents.
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const store = new Store(join(resolve(dataDir), 'inkpage.db'))
  const app = Fastify({ bodyLimit: 60 * 1024 * 1024, forceCloseConnections: true })
  const docs = new Docs(store, cwd)
  const signIn = new SignIn(cwd)
  app.addHook('preClose', async () => { await Promise.all([docs.shutdown(), signIn.cancel()]) })
  app.addHook('onClose', async () => { store.close() })

  // Only the expected addresses, and only this app's own page: blocks other websites from reaching it.
  // A firewall does not replace this, because those requests come from the person's own browser.
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff' })
    const { origin, host = '' } = req.headers
    const known = LOCAL.test(host) || allowed.includes(host.replace(/:\d+$/, '').toLowerCase())
    if (!known || (origin && origin !== `http://${host}` && origin !== `https://${host}`)) return reply.code(403).send({ error: 'Not allowed.' })
  })
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'The request was not valid.' })
    const status = e instanceof UserError ? e.status : (e.statusCode ?? 500)
    const ours = e instanceof UserError
    if (status >= 500 && !ours) console.error(e)
    return reply.code(status).send({ error: status >= 500 && !ours ? 'Something went wrong in the app.' : e.message })
  })

  await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } })

  app.get('/api/login', async req => {
    const local = isHere(req)
    const now = local ? signIn.state() : { signIn: 'none' }
    const { status, account } = now.signIn === 'waiting' ? { status: 'signed-out' } as const : await loginStatus()
    // Others on the network do not get to know whose account it is.
    return { status, local, ...now, ...(local && account && { account }) }
  })
  // There is no sign-in to the app itself, so someone on the network could change whose Claude account it uses.
  const here = async (req: FastifyRequest) => { if (!isHere(req)) throw new UserError('Signing in only works on the computer that runs InkPage.', 403) }
  app.post('/api/login', { onRequest: here }, async () => ({ url: await signIn.start() }))
  app.post('/api/login/code', { onRequest: here }, async (req, reply) => { await signIn.code(readCode(req.body)); return reply.code(204).send() })
  app.delete('/api/login', { onRequest: here }, async (_req, reply) => { await signIn.cancel(); return reply.code(204).send() })
  app.post('/api/login/out', { onRequest: here }, async (_req, reply) => {
    await signIn.cancel()
    if (!await logOut()) throw new UserError('Could not sign out. Run `claude auth logout` in a terminal.', 502)
    return reply.code(204).send()
  })
  app.get('/api/docs', async () => store.docs())
  app.post('/api/docs', async req => ({ id: await docs.create(Name.parse(req.body).name) }))
  app.patch('/api/docs/:id', async (req, reply) => { await docs.rename(Id.parse(req.params).id, Name.parse(req.body).name); return reply.code(204).send() })
  app.delete('/api/docs/:id', async (req, reply) => { await docs.delete(Id.parse(req.params).id); return reply.code(204).send() })

  const readFile = async (req: FastifyRequest) => {
    const file = await req.file()
    if (!file) throw new UserError('No file was sent.')
    return { name: file.filename.replace(/\s+/g, ' '), data: await file.toBuffer().catch(e => { throw (e as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE' ? new UserError('This file is too large.', 413) : e }) }
  }
  app.post('/api/import', async req => {
    const file = await readFile(req)
    const { name, ext } = parse(file.name)
    if (ext.toLowerCase() !== '.docx') throw new UserError('Only .docx files can be opened.')
    return { id: await docs.import(name.slice(0, 120).trim() || 'Imported', file.name, file.data) }
  })

  app.get('/api/docs/:id/content', async req => docs.content(Id.parse(req.params).id))
  app.put('/api/docs/:id/content', async req => ({ version: await docs.save(Id.parse(req.params).id, SaveBody.parse(req.body)) }))
  app.post('/api/docs/:id/media', async req => ({ media: await docs.addMedia(Id.parse(req.params).id, (await readFile(req)).data) }))
  app.get('/api/docs/:id/media', async (req, reply) => {
    const { data, mime } = await docs.media(Id.parse(req.params).id, z.object({ path: z.string().max(500) }).parse(req.query).path)
    // A drawing can carry scripts. Shown as an image it cannot run them, and opened by itself this stops it.
    return reply.type(mime).header('cache-control', 'private, max-age=3600').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").send(data)
  })

  app.get('/api/pdf', async () => ({ available: await hasPdf() }))
  app.get('/api/docs/:id/export', async (req, reply) => {
    const { format } = z.object({ format: z.enum(['docx', 'pdf']).default('docx') }).parse(req.query)
    const { name, data } = await docs.export(Id.parse(req.params).id)
    if (format === 'pdf' && !await hasPdf()) throw new UserError('PDFs need LibreOffice, which was not found on this computer.', 501)
    const file = format === 'pdf' ? await toPdf(data) : data
    if (!file) throw new UserError('LibreOffice could not make the PDF.', 502)
    reply.header('content-disposition', `attachment; filename="document.${format}"; filename*=UTF-8''${encodeURIComponent(`${name}.${format}`).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`)
    return reply.type(format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(file)
  })

  app.post('/api/docs/:id/messages', async (req, reply) => { await docs.ask(Id.parse(req.params).id, AskBody.parse(req.body)); return reply.code(202).send() })
  app.post('/api/docs/:id/cancel', async (req, reply) => { await docs.cancel(Id.parse(req.params).id); return reply.code(202).send() })
  app.post('/api/docs/:id/revert', async (req, reply) => {
    await docs.revert(Id.parse(req.params).id, z.object({ revision: z.number().int() }).parse(req.body).revision)
    return reply.code(204).send()
  })

  app.get('/api/docs/:id/events', async (req, reply) => {
    const { id } = Id.parse(req.params)
    await docs.state(id)
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const stop = await docs.watch(id, e => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`))
    const beat = setInterval(() => reply.raw.write(': ping\n\n'), 25_000)
    reply.raw.on('close', () => { clearInterval(beat); stop() })
  })

  const dist = resolve(import.meta.dirname, '../dist')
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist })
  else console.warn('The interface was not built, so there is no page to open. Run `npm run build` and start again.')
  return { app, docs }
}

import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from './app.ts'

const fail = (why: string): never => { console.error(why); process.exit(1) }
const port = Number(process.env.PORT || 4690)
if (!Number.isInteger(port) || port < 1 || port > 65_535) fail(`PORT must be a number from 1 to 65535, and it is "${process.env.PORT}".`)
// Open to the network only when the person asks for it: without team mode there is no sign-in.
const host = process.env.INKPAGE_HOST || '127.0.0.1'
const everywhere = ['0.0.0.0', '::'].includes(host)
const allowed = (process.env.INKPAGE_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
if (!everywhere) allowed.push(host.includes(':') ? `[${host}]` : host.toLowerCase())
const { app, accounts } = await buildApp(process.env.INKPAGE_DATA || join(homedir(), '.local', 'share', 'inkpage'), allowed, port + 1, process.env.INKPAGE_PROXY === '1')
await app.listen({ host, port }).catch((e: NodeJS.ErrnoException) => fail(e.code === 'EADDRINUSE'
  ? `Port ${port} is already in use. InkPage may be running already: open http://localhost:${port}, or choose another port with PORT=5000 npm start.`
  : `InkPage could not start: ${e.message}`))
const local = ['127.0.0.1', 'localhost', '::1'].includes(host)
console.log(`InkPage is running at http://${local || everywhere ? 'localhost' : allowed.at(-1)}:${port}`)
if (!local) {
  if (accounts.on()) console.warn('InkPage is open to the network in team mode. Put it behind HTTPS: without it, passwords and keys can be read on the way.')
  else console.warn('Warning: InkPage is open to the network and has no sign-in. Anyone who reaches this port can read, change and delete your documents, and use your Claude plan. Block it with a firewall, VPN or proxy.')
  if (everywhere && !allowed.length) console.warn('Other devices are still refused: list the addresses they will use in INKPAGE_ALLOWED_HOSTS, for example INKPAGE_ALLOWED_HOSTS=192.168.0.10')
}
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { void app.close().then(() => process.exit(0)) })

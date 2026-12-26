import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os'
import type { Address, LinkRole, ShareState } from '../shared/types.ts'
import type { Store } from './store.ts'

/** Networks that only exist inside this computer, such as those of containers and virtual machines. */
const INSIDE = /^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet|podman|cni|lxc|lxd)/i

/** Where other devices can reach this computer. Tailscale gives addresses from 100.64.0.0/10. */
export function reachable(all: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): Address[] {
  return Object.entries(all).flatMap(([name, list]) => (INSIDE.test(name) ? [] : list ?? []))
    .filter(x => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.'))
    .map((x): Address => ({ ip: x.address, kind: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(x.address) ? 'tailscale' : 'network' }))
    .sort((a, b) => a.kind.localeCompare(b.kind))
}

const secret = () => randomBytes(18).toString('base64url')
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }
const COOKIE = 'inkpage_guest'
const readCookie = (cookie = '') => { const v = cookie.split(/; */).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1); return v && /^[\w-]{24}$/.test(v) ? v : undefined }
/** Kept instead of the cookie, so that the database does not give it away. */
const idOf = (person: string) => createHash('sha256').update(person).digest('hex').slice(0, 32)

/** A second door to the app, for other people. It is only open while some document has a link, and each link only opens its own document. */
export class Share {
  private server: Server | null = null
  private work: Promise<unknown> = Promise.resolve()
  private guests = new WeakSet<IncomingMessage>()

  /** `port` is the one to try first, so that a firewall rule keeps working. `tell` runs when a link changed, before the door may close. */
  constructor(private handle: RequestListener, private port: number, private store: Store, private tell: () => void) {}

  isGuest(req: IncomingMessage) { return this.guests.has(req) }
  private get at() { const at = this.server?.address(); return at && typeof at === 'object' ? at.port : 0 }

  state(doc: number): ShareState {
    const link = this.store.link(doc)
    return link && this.at ? { on: true, ...link, port: this.at, addresses: reachable() } : { on: false }
  }

  /** Makes the link of a document, changes what it allows, or, with `renew`, trades it for another that nobody has. */
  async set(doc: number, role: LinkRole, renew = false) {
    const old = this.store.link(doc)
    this.store.setLink(doc, { key: old && !renew ? old.key : secret(), role }, renew)
    this.tell()
    await this.update()
  }
  async end(doc: number) { this.store.setLink(doc, null); this.tell(); await this.update() }

  /** Opens or closes the door, as the links say. Also when the app starts, and then the links are the same. */
  update(): Promise<void> {
    const next = this.work.then(async () => {
      if (!this.store.hasLinks()) return this.shut()
      if (this.server) return
      const listen = (port: number) => new Promise<Server>((resolve, reject) => {
        const s = createServer((req, res) => { this.guests.add(req); this.handle(req, res) })
        s.once('error', reject)
        s.listen(port, '0.0.0.0', () => { s.off('error', reject); resolve(s) })
      })
      const saved = this.store.sharePort()
      this.server = await listen(saved ?? this.port).catch(() => listen(0))
      // If the port was taken this time, the links should still work the next one.
      if (saved === null) this.store.setSharePort(this.at)
    })
    this.work = next.catch(() => {})
    return next
  }
  private async shut() {
    const s = this.server
    this.server = null
    if (s) await new Promise<void>(done => { s.close(() => done()); setTimeout(() => s.closeAllConnections(), 100) })
    // The moment above is for the last thing said to who is still there.
  }
  /** The app closes. The links work again when it is back. */
  close() { return this.work = this.work.then(() => this.shut()) }

  /** The cookie for whoever brings the right key. Someone who came before stays the same person. */
  enter(doc: number, key: string, cookie?: string): string | null {
    const link = this.store.link(doc)
    if (!link || !same(key, link.key)) return null
    const person = readCookie(cookie) ?? secret()
    this.store.visit(doc, idOf(person))
    return `${COOKIE}=${person}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`
  }

  /** Whether the request goes to an address of this computer, and which guest it is. */
  known(req: IncomingMessage) {
    const { host = '', cookie } = req.headers, person = readCookie(cookie)
    return { here: [...reachable().map(a => a.ip), '127.0.0.1'].some(ip => host === `${ip}:${this.at}`), guest: person ? idOf(person) : null }
  }
}

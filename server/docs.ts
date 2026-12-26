import { createHash } from 'node:crypto'
import type { Author, DocContent, DocState, Finding, Look, Message, Part, Person, Place, Revision, Selection, ServerEvent, Snapshot, StepBatch, TurnState, Versions } from '../shared/types.ts'
import { perform } from './agent.ts'
import { changesBetween } from './diff.ts'
import { tidy } from './document.ts'
import { canon, extension, IMAGES, readDocx } from './docx-read.ts'
import { writeDocx } from './docx-write.ts'
import { Package } from './docx-xml.ts'
import { UserError } from './errors.ts'
import { Live } from './live.ts'
import type { OwnClaude } from './own-claude.ts'
import type { Store } from './store.ts'
import { blank } from './template.ts'

export { UserError }

/** Typing goes into the same version for this long. After it, or after anything else, a new one starts. */
const SAME_VERSION_MS = 60_000

/** What people write is kept this long after it comes, all together. */
const KEEP_AFTER_MS = 500

/** What others see of a request that is not theirs. */
const ASKED = 'A request to Claude'
/** All the images added to one document. */
const MAX_MEDIA = 500 * 1024 * 1024

const CRASHED = 'Something went wrong in the app. No changes were kept.'

interface Turn extends TurnState { chat: string | null; abort: AbortController; done: Promise<void> }
interface Open {
  /** As it is in the database. What came after is in `live`, and `unkept` says so. */
  snap: Snapshot; look: Look; by: string | null; turn: Turn | null; listeners: Map<(e: ServerEvent) => void, Viewer>
  /** Who has it open, by the secret of their page. */
  people: Map<string, Person>
  live: Live | null
  unkept: { authors: Author[]; timer: NodeJS.Timeout; /** The last try did not work. */ failed?: boolean } | null
}

/** Who looks at a document: whose conversation they see, and what they can do now. */
export interface Viewer { chat: string | null; role(): DocState['role']; /** Also sees what was asked before team mode. */ old?: boolean }
const OWNER: Viewer = { chat: null, role: () => 'owner' }
/** A page of someone. Both are secrets of theirs: `tab` of the page, and `key` of the browser. */
export interface Visitor { tab: string; key: string; name: string; /** The account, in team mode. It counts instead of the name and the key. */ account?: Author }

export interface Ask { text: string; model: string; web: boolean; selection?: Selection }
export interface Steps { epoch: string; part: Part; version: number; client: string; steps: object[] }
export interface Save extends Snapshot { version: number; by: string }

const same = (a: Snapshot, b: Snapshot) => (['body', 'header', 'footer'] as const).every(p => (a[p] && canon(a[p])) === (b[p] && canon(b[p])))

/** Open documents, the request running on each, and who is watching. */
export class Docs {
  private open = new Map<number, Promise<Open>>()
  /** Who writes from each page, also for a moment after it closes. */
  private authors = new Map<string, Author>()

  constructor(readonly store: Store, private cwd: string) {}

  private get(id: number): Promise<Open> {
    let o = this.open.get(id)
    if (!o) {
      o = (async () => {
        const snap = this.store.snapshot(id)
        if (!snap) throw new UserError('This document does not exist.', 404)
        const { look } = await readDocx(await Package.open(this.store.base(id)))
        // Nothing is running on a document that was not open, so this request was cut off when the app stopped.
        const last = this.store.lastMessage(id)
        if (last?.role === 'user') this.store.addMessage(id, { role: 'claude', text: CRASHED, status: 'error', revisionId: null, chat: last.chat })
        return { snap, look, by: null, turn: null, listeners: new Map(), people: new Map(), live: null, unkept: null }
      })()
      this.open.set(id, o)
      o.catch(() => this.open.delete(id))
    }
    return o
  }

  /** Call it right before a change, with no `await` between the two: another request may have been waiting for the same document. */
  private mustBeFree(id: number, o: Open) {
    if (!this.open.has(id)) throw new UserError('This document does not exist.', 404)
    if (o.turn) throw new UserError('Claude is still working on this document. Wait for it to finish, or stop it.', 409)
  }

  /** The history for one conversation. What was asked of Claude in another is not told, also where an undo repeats it. */
  private told(id: number, chat: string | null, messages = this.store.messages(id, chat)): Revision[] {
    const mine = new Set(messages.map(m => m.revisionId)), all = this.store.revisions(id)
    const asked = new Set(all.filter(r => r.kind === 'claude' && mine.has(r.id)).map(r => r.label))
    const label = (r: Revision) => {
      if (r.kind === 'claude') return mine.has(r.id) ? r.label : ASKED
      if (r.kind !== 'undo') return r.label
      const [, undid, what] = /^((?:Undid: )+)(.*)$/s.exec(r.label) ?? [null, 'Undid: ', '']
      // A long one was cut when it was kept.
      return /^(Edited by hand|Created|Opened .+)$/.test(what) || [...asked].some(a => a === what || (r.label.length >= 200 && a.startsWith(what))) ? r.label : undid + ASKED
    }
    return all.map(r => ({ ...r, label: label(r) }))
  }

  private stateOf(id: number, o: Open, { chat, role, old }: Viewer = OWNER): DocState {
    const messages = this.store.messages(id, chat, old)
    return { ...this.store.doc(id)!, by: o.by, messages, revisions: this.told(id, chat, messages), ...(o.unkept?.failed && { unkept: true as const }), turn: o.turn && { phase: o.turn.phase, ...(o.turn.chat !== chat && { other: true }) }, role: role(), live: o.live && { epoch: o.live.epoch, versions: o.live.versions() } }
  }
  async state(id: number, viewer = OWNER): Promise<DocState> { return this.stateOf(id, await this.get(id), viewer) }
  async content(id: number): Promise<DocContent> {
    const o = await this.get(id)
    // What could not be saved can still be read, and copied.
    try { this.keep(id, o) } catch { /* the state says it */ }
    const live = this.liveOf(o)
    return { ...live.whole(), look: o.look, version: this.store.doc(id)!.version, epoch: live.epoch, versions: live.versions() }
  }

  private liveOf(o: Open): Live { return o.live ??= new Live(o.snap) }

  /** What somebody typed, as steps. Everyone else gets them at once. */
  async steps(id: number, s: Steps, author?: Author) {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    if (s.epoch !== o.live?.epoch) throw new UserError('This document was changed somewhere else.', 410)
    // It stays unsent in the page of whoever wrote it, instead of only in the memory of the app.
    if (o.unkept?.failed) this.keep(id, o)
    let batch
    try { batch = o.live.push(s.part, s.version, s.steps, s.client) } catch { throw new UserError('The request was not valid.') }
    if (!batch) throw new UserError('This document was changed somewhere else.', 409)
    this.send(o, { type: 'steps', epoch: s.epoch, batches: [batch] })
    this.keepSoon(id, o, author ? [author] : [])
  }

  async stepsSince(id: number, epoch: string, at: Versions): Promise<StepBatch[]> {
    const { live } = await this.get(id)
    const batches = live?.epoch === epoch ? live.since(at) : null
    if (!batches) throw new UserError('This document was changed somewhere else.', 410)
    return batches
  }

  async addPart(id: number, part: 'header' | 'footer') {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    const live = this.liveOf(o), node = live.addPart(part)
    this.send(o, { type: 'part', epoch: live.epoch, part, node })
  }

  private keepSoon(id: number, o: Open, authors: Author[], after = KEEP_AFTER_MS) {
    const all = [...o.unkept?.authors ?? []]
    for (const a of authors) { const at = all.findIndex(x => x.id === a.id); if (at < 0) all.push(a); else all[at] = a }
    // The first change sets the time, so that writing without a pause is kept too.
    if (o.unkept) o.unkept.authors = all
    else o.unkept = { authors: all, timer: setTimeout(() => { try { this.keep(id, o) } catch { /* it tries again by itself */ } }, after) }
  }

  /** Puts in the database what is only in memory. It has no `await`, so nothing comes in between. */
  private keep(id: number, o: Open) {
    if (!o.unkept || !o.live) return
    const { authors, timer, failed } = o.unkept
    clearTimeout(timer)
    try { this.written(id, o, o.live.snapshot(), authors) } catch (e) {
      console.error(e)
      o.unkept = null
      this.keepSoon(id, o, authors, 5000)
      o.unkept!.failed = true
      if (!failed) this.publish(id, o)
      throw new UserError('This document could not be saved. The disk may be full.', 507)
    }
    o.unkept = null
    o.by = null
    this.publish(id, o)
  }

  /** A revision by hand, or more of the one that is still going on. */
  private written(id: number, o: Open, next: Snapshot, authors: Author[]) {
    if (same(o.snap, next)) return
    const last = this.store.lastRevision(id)
    const goesOn = last.kind === 'manual' && Date.now() - last.createdAt < SAME_VERSION_MS
    const before = goesOn ? this.store.snapshot(id, last.id) ?? o.snap : o.snap
    const changes = changesBetween(before, next)
    if (goesOn) this.store.growRevision(id, last.id, changes, next, [...last.authors.filter(a => !authors.some(x => x.id === a.id)), ...authors])
    else this.store.addRevision(id, 'manual', 'Edited by hand', changes, next, authors)
    o.snap = next
  }

  /** Another version takes the place of this one, for the pages that are open too. */
  private become(o: Open, snap: Snapshot) {
    o.snap = snap
    if (!o.live) return
    const batches = o.live.replace(snap)
    if (!batches) o.live = new Live(snap)
    else if (batches.length) this.send(o, { type: 'steps', epoch: o.live.epoch, batches })
  }

  /** A program can watch without saying who it is, and then nobody sees it. */
  async watch(id: number, fn: (e: ServerEvent) => void, viewer = OWNER, who?: Visitor): Promise<() => void> {
    const o = await this.get(id)
    let me: Person | undefined
    if (who) {
      // The same page may be back before its old connection was given up.
      let n = o.people.get(who.tab)?.n
      if (!n) { const taken = new Set([...o.people.values()].map(p => p.n)); n = 1; while (taken.has(n)) n++ }
      me = who.account ? { n, ...who.account } : { n, id: createHash('sha256').update(who.key).digest('hex').slice(0, 12), name: who.name || `Guest ${n}` }
      o.people.set(who.tab, me)
      if (!who.account) this.remember(who.tab, me)
    }
    o.listeners.set(fn, viewer)
    // Who it is goes first: the state says who wrote what.
    if (me) fn({ type: 'you', n: me.n, id: me.id })
    fn({ type: 'state', state: this.stateOf(id, o, viewer) })
    if (me) this.meet(o); else fn({ type: 'people', people: [...o.people.values()] })
    return () => {
      o.listeners.delete(fn)
      if (who && o.people.get(who.tab) === me) { o.people.delete(who.tab); this.meet(o) }
    }
  }

  /** Where someone is, and their name now. The name of an account does not change. */
  async presence(id: number, tab: string, name: string, at?: Place, account?: Author) {
    const o = await this.get(id), p = o.people.get(tab)
    if (!p || (account && p.id !== account.id)) return
    p.name = account?.name ?? (name || `Guest ${p.n}`)
    p.at = at
    if (!account) this.remember(tab, p)
    this.meet(o)
  }
  author(tab: unknown): Author | undefined { return typeof tab === 'string' ? this.authors.get(tab) : undefined }
  private remember(tab: string, { id, name }: Author) {
    this.authors.delete(tab)
    this.authors.set(tab, { id, name })
    if (this.authors.size > 1000) this.authors.delete(this.authors.keys().next().value!)
  }
  private meet(o: Open) { this.send(o, { type: 'people', people: [...o.people.values()].sort((a, b) => a.n - b.n) }) }

  /** Tells everyone again how the document is, because what they can do changed. */
  async refresh(id: number) { this.publish(id, await this.get(id)) }

  async create(name: string, author?: Author): Promise<number> {
    const base = await blank()
    return this.store.create(name, base, (await readDocx(await Package.open(base))).snapshot, 'Created', author)
  }

  async import(name: string, file: string, data: Buffer, author?: Author): Promise<number> {
    let opened
    try { opened = await readDocx(await Package.open(data)) } catch (e) {
      // Only messages written for the person end like a sentence of ours.
      throw new UserError(/^This file /.test((e as Error).message) ? (e as Error).message : 'This file could not be read as .docx.')
    }
    return this.store.create(name, data, opened.snapshot, `Opened ${file}`, author)
  }

  async rename(id: number, name: string) { const o = await this.get(id); this.store.rename(id, name); this.publish(id, o) }

  async delete(id: number) { const o = await this.get(id); this.mustBeFree(id, o); clearTimeout(o.unkept?.timer); o.unkept = null; this.open.delete(id); this.store.delete(id); this.send(o, { type: 'gone' }) }

  /** What the person wrote. It must have been written on the current version, or it would erase what came after. */
  async save(id: number, s: Save, author?: Author): Promise<number> {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    this.keep(id, o)
    if (s.version !== this.store.doc(id)!.version) throw new UserError('This document was changed somewhere else.', 409)
    let next
    try { next = tidy(s) } catch { throw new UserError('The request was not valid.') }
    if (same(o.snap, next)) return s.version
    this.written(id, o, next, author ? [author] : [])
    this.become(o, next)
    o.by = s.by
    this.publish(id, o)
    return this.store.doc(id)!.version
  }

  /** Puts the document back to how it was just before a revision. This is a revision too, so it can be undone. */
  async revert(id: number, revision: number, author?: Author) {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    this.keep(id, o)
    const target = this.store.revisions(id).find(r => r.id === revision)
    const snap = target && this.store.snapshot(id, revision)
    if (!snap) throw new UserError('That version is no longer available.', 404)
    this.store.addRevision(id, 'undo', `Undid: ${target.label}`, [], snap, author ? [author] : [])
    this.become(o, snap)
    o.by = null
    this.publish(id, o)
  }

  async export(id: number): Promise<{ name: string; data: Buffer }> {
    const o = await this.get(id)
    this.keep(id, o)
    return { name: this.store.doc(id)!.name, data: await writeDocx(this.store.base(id), o.snap, name => this.store.media(id, name)) }
  }

  async addMedia(id: number, data: Buffer): Promise<string> {
    await this.get(id)
    const kind = data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg' : /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1')) ? 'gif' : null
    if (!kind) throw new UserError('Only PNG, JPEG and GIF images can be added.')
    if (this.store.mediaSize(id) + data.length > MAX_MEDIA) throw new UserError('This document has too many images.', 413)
    const name = `${createHash('sha256').update(data).digest('hex')}.${kind}`
    this.store.putMedia(id, name, data)
    return name
  }

  async media(id: number, path: string): Promise<{ data: Buffer; mime: string }> {
    await this.get(id)
    const mime = IMAGES[extension(path)]
    const data = mime && (this.store.media(id, path) ?? await (await Package.open(this.store.base(id))).data(path))
    if (!data) throw new UserError('That image does not exist.', 404)
    return { data, mime }
  }

  /** `own` is whose Claude account answers, when it is not the owner's. */
  async ask(id: number, ask: Ask, author?: Author, own?: OwnClaude) {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    this.keep(id, o)
    const chat = own?.id ?? null
    this.store.addMessage(id, { role: 'user', text: ask.text, status: 'ok', revisionId: null, chat })
    const turn: Turn = { chat, abort: new AbortController(), phase: 'writing', done: Promise.resolve() }
    o.turn = turn
    turn.done = this.run(id, o, turn, ask, author, own?.home).catch(e => {
      console.error(e)
      this.answer(id, o, { text: CRASHED, status: 'error' })
    }).catch(e => { console.error(e) }) // Not even the answer could be kept, as when the disk is full.
    this.publish(id, o)
  }

  /** A guest only stops what they asked. */
  async cancel(id: number, chat: string | null = null) {
    const { turn } = await this.get(id)
    if (turn && chat !== null && turn.chat !== chat) throw new UserError('Only who asked can stop this.', 403)
    turn?.abort.abort()
  }
  /** Stops what was asked by whoever can no longer change the document. */
  async cancelUnless(can: (id: number, chat: string) => boolean) {
    const open = await Promise.allSettled([...this.open].map(async ([id, o]) => ({ id, turn: (await o).turn })))
    const turns = open.flatMap(x => (x.status === 'fulfilled' && x.value.turn && x.value.turn.chat !== null && !can(x.value.id, x.value.turn.chat) ? [x.value.turn] : []))
    turns.forEach(t => t.abort.abort())
    await Promise.all(turns.map(t => t.done))
  }
  async settled(id: number) { await (await this.get(id)).turn?.done }

  async shutdown() {
    const open = await Promise.allSettled([...this.open].map(async ([id, o]) => ({ id, o: await o })))
    for (const x of open) if (x.status === 'fulfilled') { try { this.keep(x.value.id, x.value.o) } catch (e) { console.error(e) } clearTimeout(x.value.o.unkept?.timer) }
    const turns = open.flatMap(x => (x.status === 'fulfilled' && x.value.o.turn) || [])
    turns.forEach(t => t.abort.abort())
    await Promise.all(turns.map(t => t.done))
  }

  /** Works on a copy. The open document only changes once the result has been checked. */
  private async run(id: number, o: Open, turn: Turn, ask: Ask, author?: Author, home?: string) {
    const res = await perform({
      ...ask, snapshot: o.snap, look: o.look, history: this.told(id, turn.chat).slice(-6).map(r => r.label), cwd: this.cwd, home, signal: turn.abort.signal,
      onPhase: phase => { turn.phase = phase; this.send(o, { type: 'phase', phase }) },
    })
    const { web } = res
    if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled', web })
    if ('error' in res) return this.answer(id, o, { text: res.error, status: 'error', script: res.script, web })
    if (!res.snapshot) return this.answer(id, o, { text: res.reply, status: 'ok', script: res.script, web })
    const revisionId = this.store.addRevision(id, 'claude', ask.text, res.changes, res.snapshot, author ? [author] : [])
    this.become(o, res.snapshot)
    o.by = null
    this.answer(id, o, { text: 'Done.', status: 'ok', revisionId, steps: res.summary, script: res.script, web })
  }

  private answer(id: number, o: Open, m: { text: string; status: Message['status']; revisionId?: number; steps?: string[]; script?: string; web?: Finding[] }) {
    const chat = o.turn?.chat ?? null
    o.turn = null
    try { this.store.addMessage(id, { role: 'claude', revisionId: null, ...m, chat }) } finally { this.publish(id, o) }
  }

  private publish(id: number, o: Open) { for (const [fn, viewer] of o.listeners) fn({ type: 'state', state: this.stateOf(id, o, viewer) }) }
  private send(o: Open, e: ServerEvent) { for (const fn of [...o.listeners.keys()]) fn(e) }
}

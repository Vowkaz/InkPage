import { createHash } from 'node:crypto'
import type { DocContent, DocState, Finding, Look, Message, Selection, ServerEvent, Snapshot, TurnState } from '../shared/types.ts'
import { perform } from './agent.ts'
import { changesBetween } from './diff.ts'
import { tidy } from './document.ts'
import { canon, extension, IMAGES, readDocx } from './docx-read.ts'
import { writeDocx } from './docx-write.ts'
import { Package } from './docx-xml.ts'
import type { Store } from './store.ts'
import { blank } from './template.ts'

export class UserError extends Error { constructor(message: string, readonly status = 400) { super(message) } }

/** Typing goes into the same version for this long. After it, or after anything else, a new one starts. */
const SAME_VERSION_MS = 60_000

const CRASHED = 'Something went wrong in the app. No changes were kept.'

interface Turn extends TurnState { abort: AbortController; done: Promise<void> }
interface Open { snap: Snapshot; look: Look; by: string | null; turn: Turn | null; listeners: Set<(e: ServerEvent) => void> }

export interface Ask { text: string; model: string; web: boolean; selection?: Selection }
export interface Save extends Snapshot { version: number; by: string }

const same = (a: Snapshot, b: Snapshot) => (['body', 'header', 'footer'] as const).every(p => (a[p] && canon(a[p])) === (b[p] && canon(b[p])))

/** Open documents, the request running on each, and who is watching. */
export class Docs {
  private open = new Map<number, Promise<Open>>()

  constructor(readonly store: Store, private cwd: string) {}

  private get(id: number): Promise<Open> {
    let o = this.open.get(id)
    if (!o) {
      o = (async () => {
        const snap = this.store.snapshot(id)
        if (!snap) throw new UserError('This document does not exist.', 404)
        const { look } = await readDocx(await Package.open(this.store.base(id)))
        // Nothing is running on a document that was not open, so this request was cut off when the app stopped.
        if (this.store.messages(id).at(-1)?.role === 'user') this.store.addMessage(id, { role: 'claude', text: CRASHED, status: 'error', revisionId: null })
        return { snap, look, by: null, turn: null, listeners: new Set() }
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

  private stateOf(id: number, o: Open): DocState {
    return { ...this.store.doc(id)!, by: o.by, messages: this.store.messages(id), revisions: this.store.revisions(id), turn: o.turn && { phase: o.turn.phase } }
  }
  async state(id: number): Promise<DocState> { return this.stateOf(id, await this.get(id)) }
  async content(id: number): Promise<DocContent> { const o = await this.get(id); return { ...o.snap, look: o.look, version: this.store.doc(id)!.version } }

  async watch(id: number, fn: (e: ServerEvent) => void): Promise<() => void> {
    const o = await this.get(id)
    o.listeners.add(fn)
    fn({ type: 'state', state: this.stateOf(id, o) })
    return () => { o.listeners.delete(fn) }
  }

  async create(name: string): Promise<number> {
    const base = await blank()
    return this.store.create(name, base, (await readDocx(await Package.open(base))).snapshot, 'Created')
  }

  async import(name: string, file: string, data: Buffer): Promise<number> {
    let opened
    try { opened = await readDocx(await Package.open(data)) } catch (e) {
      // Only messages written for the person end like a sentence of ours.
      throw new UserError(/^This file /.test((e as Error).message) ? (e as Error).message : 'This file could not be read as .docx.')
    }
    return this.store.create(name, data, opened.snapshot, `Opened ${file}`)
  }

  async rename(id: number, name: string) { const o = await this.get(id); this.store.rename(id, name); this.publish(id, o) }

  async delete(id: number) { this.mustBeFree(id, await this.get(id)); this.open.delete(id); this.store.delete(id) }

  /** What the person wrote. It must have been written on the current version, or it would erase what came after. */
  async save(id: number, s: Save): Promise<number> {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    if (s.version !== this.store.doc(id)!.version) throw new UserError('This document was changed somewhere else.', 409)
    let next
    try { next = tidy(s) } catch { throw new UserError('The request was not valid.') }
    if (same(o.snap, next)) return s.version
    const last = this.store.lastRevision(id)
    const goesOn = last.kind === 'manual' && Date.now() - last.createdAt < SAME_VERSION_MS
    const before = goesOn ? this.store.snapshot(id, last.id) ?? o.snap : o.snap
    const changes = changesBetween(before, next)
    if (goesOn) this.store.growRevision(id, last.id, changes, next)
    else this.store.addRevision(id, 'manual', 'Edited by hand', changes, next)
    o.snap = next
    o.by = s.by
    this.publish(id, o)
    return this.store.doc(id)!.version
  }

  /** Puts the document back to how it was just before a revision. This is a revision too, so it can be undone. */
  async revert(id: number, revision: number) {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    const target = this.store.revisions(id).find(r => r.id === revision)
    const snap = target && this.store.snapshot(id, revision)
    if (!snap) throw new UserError('That version is no longer available.', 404)
    this.store.addRevision(id, 'undo', `Undid: ${target.label}`, [], snap)
    o.snap = snap
    o.by = null
    this.publish(id, o)
  }

  async export(id: number): Promise<{ name: string; data: Buffer }> {
    const o = await this.get(id)
    return { name: this.store.doc(id)!.name, data: await writeDocx(this.store.base(id), o.snap, name => this.store.media(id, name)) }
  }

  async addMedia(id: number, data: Buffer): Promise<string> {
    await this.get(id)
    const kind = data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : data.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg' : /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1')) ? 'gif' : null
    if (!kind) throw new UserError('Only PNG, JPEG and GIF images can be added.')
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

  async ask(id: number, ask: Ask) {
    const o = await this.get(id)
    this.mustBeFree(id, o)
    this.store.addMessage(id, { role: 'user', text: ask.text, status: 'ok', revisionId: null })
    const turn: Turn = { abort: new AbortController(), phase: 'writing', done: Promise.resolve() }
    o.turn = turn
    turn.done = this.run(id, o, turn, ask).catch(e => {
      console.error(e)
      this.answer(id, o, { text: CRASHED, status: 'error' })
    }).catch(e => { console.error(e) }) // Not even the answer could be kept, as when the disk is full.
    this.publish(id, o)
  }

  async cancel(id: number) { (await this.get(id)).turn?.abort.abort() }
  async settled(id: number) { await (await this.get(id)).turn?.done }

  async shutdown() {
    const turns = (await Promise.allSettled(this.open.values())).flatMap(o => (o.status === 'fulfilled' && o.value.turn) || [])
    turns.forEach(t => t.abort.abort())
    await Promise.all(turns.map(t => t.done))
  }

  /** Works on a copy. The open document only changes once the result has been checked. */
  private async run(id: number, o: Open, turn: Turn, ask: Ask) {
    const res = await perform({
      ...ask, snapshot: o.snap, look: o.look, history: this.store.revisions(id).slice(-6).map(r => r.label), cwd: this.cwd, signal: turn.abort.signal,
      onPhase: phase => { turn.phase = phase; this.send(o, { type: 'phase', phase }) },
    })
    const { web } = res
    if (turn.abort.signal.aborted) return this.answer(id, o, { text: 'Stopped. No changes were kept.', status: 'cancelled', web })
    if ('error' in res) return this.answer(id, o, { text: res.error, status: 'error', script: res.script, web })
    if (!res.snapshot) return this.answer(id, o, { text: res.reply, status: 'ok', script: res.script, web })
    const revisionId = this.store.addRevision(id, 'claude', ask.text, res.changes, res.snapshot)
    o.snap = res.snapshot
    o.by = null
    this.answer(id, o, { text: 'Done.', status: 'ok', revisionId, steps: res.summary, script: res.script, web })
  }

  private answer(id: number, o: Open, m: { text: string; status: Message['status']; revisionId?: number; steps?: string[]; script?: string; web?: Finding[] }) {
    o.turn = null
    try { this.store.addMessage(id, { role: 'claude', revisionId: null, ...m }) } finally { this.publish(id, o) }
  }

  private publish(id: number, o: Open) { this.send(o, { type: 'state', state: this.stateOf(id, o) }) }
  private send(o: Open, e: ServerEvent) { for (const fn of o.listeners) fn(e) }
}

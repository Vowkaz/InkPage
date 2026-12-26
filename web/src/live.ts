import type { Node as PMNode, Slice } from '@tiptap/pm/model'
import { EditorState, Plugin, type Transaction } from '@tiptap/pm/state'
import { fixTablesKey } from '@tiptap/pm/tables'
import { Step } from '@tiptap/pm/transform'
import { collab, getVersion, receiveTransaction, sendableSteps } from 'prosemirror-collab'
import { ref } from 'vue'
import { PARTS } from '../../shared/text.ts'
import type { DocContent, LiveAt, Part, StepBatch, Versions } from '../../shared/types.ts'

/** What this needs of an editor, so that it can be tested without a page. */
export interface View { state: EditorState; dispatch(tr: Transaction): void }
export interface Wire {
  send(body: { epoch: string; part: Part; version: number; client: string; steps: object[] }): Promise<unknown>
  since(epoch: string, at: Versions): Promise<{ batches: StepBatch[] }>
  load(): Promise<DocContent>
}
interface Hooks {
  view(part: Part): View | undefined
  /** The document comes whole again, and the editors start over with it. They must be there when this ends. */
  restart(content: DocContent): Promise<void>
  /** Something went wrong that trying again may solve. */
  failed(e: Error): void
  /** This was typed where someone else changed everything at the same time, and is gone. */
  lost(text: string): void
}
type Refusal = Error & { status?: number }

const PAUSE = 150
const AGAIN = 2500

export const liveSteps = (version: number, client: string) => collab({ version, clientID: client })

/** The server mends the tables, for everyone at once. */
export const mendedThere = () => new Plugin({ filterTransaction: tr => !tr.getMeta(fixTablesKey) })

/** Sends what is typed here and brings what others type. One of these for each page that is open. */
export class LiveClient {
  /** What was written here and is not on the server yet. */
  readonly pending = ref(false)
  readonly sending = ref(false)
  /** What is here cannot be put together with what is on the server. It stays on the screen until the person decides. */
  readonly conflict = ref(false)
  private wire: Wire; private hooks: Hooks; readonly client: string
  private epoch = ''
  private timer: ReturnType<typeof setTimeout> | undefined
  /** One thing at a time talks to the server, so that nothing overtakes. */
  private turn: Promise<unknown> = Promise.resolve()
  private locked = false
  /** Something came that did not fit, and what was before it could not be brought yet. */
  private behind = false

  constructor(wire: Wire, hooks: Hooks, client: string) { this.wire = wire; this.hooks = hooks; this.client = client }

  /** The editors now show this content, from the start. */
  opened(at: LiveAt) { this.epoch = at.epoch; this.conflict.value = false; this.look() }

  private views() { return PARTS.flatMap(part => { const view = this.hooks.view(part); return view ? [{ part, view }] : [] }) }
  private look() { this.pending.value = this.views().some(v => sendableSteps(v.view.state)) }
  private versions(): Versions { const at: Versions = { body: null, header: null, footer: null }; for (const v of this.views()) at[v.part] = getVersion(v.view.state); return at }

  /** Something may have been typed. */
  changed() { this.look(); if (this.pending.value) this.later(PAUSE) }
  private later(ms: number) { this.timer ??= setTimeout(() => { this.timer = undefined; void this.settle() }, ms) }

  /** While Claude works nothing can be sent. What was typed just before goes on top of the result. */
  lock(on: boolean) { if (this.locked === on) return; this.locked = on; if (!on) this.changed() }

  private queue<T>(job: () => Promise<T>): Promise<T> { const next = this.turn.then(job); this.turn = next.catch(() => {}); return next }

  /** Sends all there is. False when something is still only here. */
  settle(): Promise<boolean> {
    return this.queue(async () => {
      clearTimeout(this.timer); this.timer = undefined
      if (this.behind) {
        try { await this.pull() } catch (e) { if (retry(e)) this.later(AGAIN); this.look(); return !this.pending.value }
      }
      // Others may be typing too, and each time one of them gets there first, this goes again on top.
      for (let i = 0; i < 50; i++) {
        this.look()
        if (!this.pending.value) return true
        if (this.conflict.value || this.locked) return false
        this.sending.value = true
        try { await this.once() } catch (e) {
          const { status } = e as Refusal
          // Claude just started, or the page has to try again.
          if (status !== 409) this.hooks.failed(e as Error)
          if (retry(e)) this.later(AGAIN)
          return false
        } finally { this.sending.value = false }
      }
      this.later(PAUSE)
      return false
    })
  }

  private async once() {
    for (const { part, view } of this.views()) {
      const s = sendableSteps(view.state)
      if (!s) continue
      const before = s.version
      try {
        await this.wire.send({ epoch: this.epoch, part, version: s.version, client: this.client, steps: s.steps.map(x => x.toJSON()) })
      } catch (e) {
        const { status } = e as Refusal
        if (status === 410) { await this.restart(); return }
        if (status !== 409) throw e
        await this.pull()
        const now = this.hooks.view(part)
        // Nothing new came, so it was not the version: Claude is at work.
        if (now && getVersion(now.state) === before) throw e
        return
      }
      // Usually the event has brought it already.
      const now = this.hooks.view(part)
      if (now && getVersion(now.state) === before) await this.pull()
    }
  }

  private async pull() {
    try { this.take((await this.wire.since(this.epoch, this.versions())).batches) } catch (e) { if ((e as Refusal).status === 410) await this.restart(); else throw e }
    this.behind = false
  }

  /** Whether they follow what is here. */
  private take(batches: StepBatch[]): boolean {
    let whole = true
    for (const b of batches) {
      const view = this.hooks.view(b.part)
      const at = view && getVersion(view.state)
      if (view === undefined || at === undefined || b.from > at) { whole = false; continue }
      const steps = b.steps.slice(at - b.from), clients = b.clients.slice(at - b.from)
      if (!steps.length) continue
      const mine = typed(view.state).slice(clients.filter(c => c === this.client).length)
      view.dispatch(receiveTransaction(view.state, steps.map(s => Step.fromJSON(view.state.schema, s)), clients, { mapSelectionBackward: true }))
      const left = typed(this.hooks.view(b.part)!.state)
      const lost = mine.filter(x => { if (x !== left[0]) return true; left.shift(); return false }).join('')
      if (lost.trim()) this.hooks.lost(lost)
    }
    this.look()
    return whole
  }

  /** Steps that came with an event. */
  receive(epoch: string, batches: StepBatch[]) { if (this.epoch && (epoch !== this.epoch || !this.take(batches))) this.catchUp() }

  /** Where the server is. An event can be lost with the connection. */
  at(live: LiveAt | null) {
    if (!this.epoch) return
    const mine = this.versions()
    if (live?.epoch !== this.epoch || PARTS.some(p => (live.versions[p] === null) !== (mine[p] === null) || (live.versions[p] ?? 0) > (mine[p] ?? 0))) this.catchUp()
  }
  private catchUp() { if (this.conflict.value) return; this.behind = true; void this.queue(() => this.pull()).catch(e => { if (retry(e)) this.later(AGAIN) }) }

  /** The server began again. What was not sent goes on top, if what is under it is still the same. */
  private async restart(): Promise<void> {
    const mine = this.views().flatMap(({ part, view }) => { const s = sendableSteps(view.state); return s ? [{ part, steps: s.steps, under: confirmed(view.state) }] : [] })
    const now = await this.wire.load()
    if (mine.some(m => !now[m.part] || !m.under.eq(m.under.type.schema.nodeFromJSON(now[m.part]!)))) { this.conflict.value = true; return }
    // Typed while the document was on its way.
    const late = this.views().some(({ part, view }) => (sendableSteps(view.state)?.steps.length ?? 0) !== (mine.find(m => m.part === part)?.steps.length ?? 0))
    if (late) return this.restart()
    await this.hooks.restart(now)
    this.epoch = now.epoch
    for (const m of mine) {
      const view = this.hooks.view(m.part)!
      const tr = view.state.tr
      for (const s of m.steps) tr.step(Step.fromJSON(view.state.schema, s.toJSON()))
      view.dispatch(tr)
    }
    this.look()
    if (this.pending.value) this.later(PAUSE)
  }

  /** The person gives up what is only here. */
  async discard() { await this.queue(async () => { const now = await this.wire.load(); await this.hooks.restart(now); this.opened(now) }) }

  /** After Claude or an undo the editors begin again, so that undoing does not mix the two. Not while something is on its way. */
  fresh() { return this.queue(async () => { this.look(); if (this.pending.value || this.conflict.value) return false; const now = await this.wire.load(); this.look(); if (this.pending.value) return false; await this.hooks.restart(now); this.opened(now); return true }) }

  /** The page closes. The editors can go once this is called: what is left is sent from what they had. */
  close(): Promise<unknown> {
    const last = new Map<Part, View>()
    const keep = (part: Part, state: EditorState) => { const v: View = { state, dispatch: tr => { v.state = v.state.apply(tr) } }; last.set(part, v) }
    for (const { part, view } of this.views()) keep(part, view.state)
    this.hooks = {
      view: part => last.get(part), failed: () => {}, lost: () => {},
      restart: async now => { for (const [part, v] of last) if (now[part]) keep(part, EditorState.create({ doc: v.state.schema.nodeFromJSON(now[part]), plugins: [liveSteps(now.versions[part]!, this.client)] })) },
    }
    // Nobody tells this page any more when Claude is done, so it asks.
    this.locked = false
    this.behind = false
    return this.settle()
  }
}

const retry = (e: unknown) => ![400, 401, 403, 404].includes((e as Refusal).status ?? 0)
/** The words of each step that is not on the server yet, or nothing for one that adds none. */
const typed = (state: EditorState): string[] => (sendableSteps(state)?.steps ?? []).map(s => { const { slice } = s as Step & { slice?: Slice }; return slice ? slice.content.textBetween(0, slice.content.size, ' ') : '' })

/** The document without what was not sent. */
function confirmed(state: EditorState): PMNode {
  const { unconfirmed } = state.plugins.find(p => (p as unknown as { key: string }).key.startsWith('collab$'))!.getState(state) as { unconfirmed: { inverted: Step }[] }
  const tr = state.tr
  for (const u of [...unconfirmed].reverse()) tr.step(u.inverted)
  return tr.doc
}

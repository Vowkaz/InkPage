import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { fixTables } from '@tiptap/pm/tables'
import { Step, Transform } from '@tiptap/pm/transform'
import { randomUUID } from 'node:crypto'
import { fixIds } from '../shared/ids.ts'
import { schema } from '../shared/schema.ts'
import { newId, PARTS } from '../shared/text.ts'
import { checkValues } from './values.ts'
import type { Node, Part, Snapshot, StepBatch, Versions } from '../shared/types.ts'

/** Whoever fell behind by more than this starts over with the whole document. */
const KEEP = 5000
const SERVER = 'server'

interface Text { doc: PMNode; log: { step: object; client: string }[]; /** The version before the first step of the log. */ first: number; /** Added here, and not written in yet. */ fresh: boolean }
const versionOf = (t: Text) => t.first + t.log.length

/** The document while people write in it. It puts the steps of everyone in one order, and each page redoes on top what it had not sent. */
export class Live {
  readonly epoch = randomUUID()
  private parts: Record<Part, Text | null>

  constructor(snap: Snapshot) {
    const open = (n: Node | null): Text | null => n && { doc: schema().nodeFromJSON(n), log: [], first: 0, fresh: false }
    this.parts = { body: open(snap.body), header: open(snap.header), footer: open(snap.footer) }
  }

  versions(): Versions { return Object.fromEntries(PARTS.map(p => [p, this.parts[p] && versionOf(this.parts[p])])) as Versions }

  snapshot(): Snapshot {
    return Object.fromEntries(PARTS.map(p => { const t = this.parts[p]; return [p, t && !t.fresh ? t.doc.toJSON() : null] })) as unknown as Snapshot
  }

  /** Everything there is, also a header that is still empty. */
  whole(): Snapshot { return Object.fromEntries(PARTS.map(p => [p, this.parts[p]?.doc.toJSON() ?? null])) as unknown as Snapshot }

  /** Null when the page has not seen the latest steps. It throws when the steps do not fit, and then none of them counts. */
  push(part: Part, version: number, steps: object[], client: string): StepBatch | null {
    const t = this.parts[part]
    if (!t) throw new Error('There is no such part.')
    if (version !== versionOf(t)) return null
    const tr = new Transform(t.doc)
    for (const s of steps) tr.step(Step.fromJSON(schema(), s))
    tr.doc.check()
    checkValues(tr.doc, t.doc)
    const sent = tr.steps.length
    // Only here, and only tables that changed: pages that each mended a table would go on answering one another.
    const mended = fixTables(EditorState.create({ doc: tr.doc }), EditorState.create({ doc: t.doc }))
    for (const s of mended?.steps ?? []) tr.step(s)
    const taken = new Set<string>()
    for (const p of PARTS) if (p !== part) this.parts[p]?.doc.descendants(n => { if (n.attrs.id) taken.add(n.attrs.id) })
    fixIds(tr.doc, () => tr, taken)
    return this.add(part, t, tr, sent, client)
  }

  private add(part: Part, t: Text, tr: Transform, sent: number, client: string): StepBatch {
    const from = versionOf(t)
    const added = tr.steps.map((s, i) => ({ step: s.toJSON() as object, client: i < sent ? client : SERVER }))
    t.log.push(...added)
    if (t.log.length > KEEP) { t.first += t.log.length - KEEP; t.log.splice(0, t.log.length - KEEP) }
    t.doc = tr.doc
    if (added.length) t.fresh = false
    return { part, from, steps: added.map(a => a.step), clients: added.map(a => a.client) }
  }

  /** What came after these versions. Null when it is not kept any more, or the parts are not the same. */
  since(at: Versions): StepBatch[] | null {
    const out: StepBatch[] = []
    for (const part of PARTS) {
      const t = this.parts[part], from = at[part]
      if (!t || from === null) { if (t || from !== null) return null; continue }
      if (from < t.first || from > versionOf(t)) return null
      const missed = t.log.slice(from - t.first)
      if (missed.length) out.push({ part, from, steps: missed.map(m => m.step), clients: missed.map(m => m.client) })
    }
    return out
  }

  /** Goes to another version with steps as small as they can be. Null when a part comes or goes, which steps cannot do. */
  replace(next: Snapshot): StepBatch[] | null {
    if (PARTS.some(p => !next[p] !== (!this.parts[p] || this.parts[p].fresh))) return null
    return PARTS.flatMap(part => {
      const t = this.parts[part]
      if (!t || t.fresh) return []
      const tr = between(t.doc, schema().nodeFromJSON(next[part]!))
      return tr.steps.length ? [this.add(part, t, tr, tr.steps.length, SERVER)] : []
    })
  }

  addPart(part: 'header' | 'footer'): Node {
    const t = this.parts[part] ??= { doc: schema().nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: newId() } }] }), log: [], first: 0, fresh: true }
    return t.doc.toJSON()
  }
}

/** The steps from one document to another. Blocks that are the same stay out of them, so that what is typed there is not lost. */
function between(old: PMNode, next: PMNode): Transform {
  const tr = new Transform(old)
  const a = old.children, b = next.children
  let start = 0, end = 0
  while (start < Math.min(a.length, b.length) && a[start].eq(b[start])) start++
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end].eq(b[b.length - 1 - end])) end++
  const was = a.slice(start, a.length - end), now = b.slice(start, b.length - end)
  if (!was.length && !now.length) return tr
  const at = [a.slice(0, start).reduce((n, x) => n + x.nodeSize, 0)]
  for (const x of was) at.push(at.at(-1)! + x.nodeSize)
  // From the end, so that the places before are still right.
  let i = was.length, j = now.length
  for (const [oi, ni] of [...stay(was, now).reverse(), [-1, -1]]) {
    if (oi + 1 < i || ni + 1 < j) tr.replaceWith(at[oi + 1], at[i], now.slice(ni + 1, j))
    if (oi >= 0 && !was[oi].eq(now[ni])) rewrite(tr, at[oi], was[oi], now[ni])
    i = oi; j = ni
  }
  return tr.doc.eq(next) ? tr : new Transform(old).replaceWith(0, old.content.size, next.content)
}

/** The most blocks that are in both, by id, in the same order: where each one is in the old and in the new. */
function stay(was: readonly PMNode[], now: readonly PMNode[]): [number, number][] {
  const places = new Map(was.map((x, i) => [x.attrs.id, i]))
  // The longest run that only goes up: `ends[n]` is the lowest end of a run of n + 1.
  const ends: { pair: [number, number]; before?: (typeof ends)[number] }[] = []
  for (const [ni, x] of now.entries()) {
    const oi = x.attrs.id ? places.get(x.attrs.id) : undefined
    if (oi === undefined) continue
    let lo = 0, hi = ends.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid].pair[0] < oi) lo = mid + 1; else hi = mid }
    ends[lo] = { pair: [oi, ni], before: ends[lo - 1] }
  }
  const out: [number, number][] = []
  for (let e = ends.at(-1); e; e = e.before) out.push(e.pair)
  return out.reverse()
}

function rewrite(tr: Transform, pos: number, was: PMNode, now: PMNode) {
  if (was.sameMarkup(now)) {
    const from = was.content.findDiffStart(now.content)!, to = was.content.findDiffEnd(now.content)!
    // In "aab" to "aaab" both ends claim the same letter.
    const over = Math.max(0, from - Math.min(to.a, to.b))
    const small = new Transform(was)
    try { small.replace(from, to.a + over, now.slice(from, to.b + over)) } catch { /* the whole block, then */ }
    if (small.doc.eq(now)) { tr.replace(pos + 1 + from, pos + 1 + to.a + over, now.slice(from, to.b + over)); return }
  }
  tr.replaceWith(pos, pos + was.nodeSize, now)
}

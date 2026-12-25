import { blocksOf, inlineText, readable, walk } from '../shared/text.ts'
import type { Change, Node, Snapshot } from '../shared/types.ts'
import { canon } from './docx-read.ts'

const MAX_CELLS = 4_000_000
const words = (s: string) => s.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? []

/** What is new in a text, as ranges of it, and what is gone, with where it was. By whole words. */
export function compare(before: string, after: string): Required<Pick<Change, 'ranges' | 'gone'>> {
  const [a, b] = [words(before), words(after)]
  let head = 0, tail = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail)
  /** Pairs of words that stay, as positions in `x` and `y`. */
  const kept: [number, number][] = []
  if (x.length && y.length && x.length * y.length <= MAX_CELLS) {
    const w = y.length + 1
    const len = new Uint32Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
    for (let i = 0, j = 0; i < x.length && j < y.length;) {
      if (x[i] === y[j]) kept.push([i++, j++])
      else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++
      else j++
    }
  }
  // A space alone between two changes is not worth keeping: it only cuts the sentence in bits.
  const solid = kept.filter(([i, j], k) => x[i].trim() || (kept[k - 1]?.[0] === i - 1 && kept[k - 1][1] === j - 1) || (kept[k + 1]?.[0] === i + 1 && kept[k + 1][1] === j + 1))
  const ranges: [number, number][] = [], gone: { at: number; text: string }[] = []
  let [i, j] = [0, 0], at = b.slice(0, head).join('').length
  for (const [p, q] of [...solid, [x.length, y.length]]) {
    const added = y.slice(j, q).join(''), removed = x.slice(i, p).join('')
    if (removed) gone.push({ at, text: removed })
    if (added) ranges.push([at, at + added.length])
    at += added.length + (y[q]?.length ?? 0)
    i = p + 1; j = q + 1
  }
  return { ranges, gone }
}

/** The longest run of items already in order, so that as few as possible count as moved. */
function inOrder(list: number[]): Set<number> {
  const ends: number[] = [], back: number[] = []
  list.forEach((v, i) => {
    let lo = 0, hi = ends.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[ends[m]] < v) lo = m + 1; else hi = m }
    back[i] = lo ? ends[lo - 1] : -1
    ends[lo] = i
  })
  const out = new Set<number>()
  for (let i = ends.at(-1) ?? -1; i >= 0; i = back[i]) out.add(i)
  return out
}

const leaves = (s: Snapshot) => blocksOf(s).filter(b => b.node.type !== 'table')
const ids = (n: Node) => n.attrs!.id as string
const looks = (b: { node: Node; parent: Node }) => {
  const cell = b.parent.type === 'tableCell' ? { fill: b.parent.attrs?.fill, cpr: b.parent.attrs?.cpr } : null
  return canon(b.node) + JSON.stringify(cell)
}

/** Everything that differs between two versions. */
export function changesBetween(before: Snapshot, after: Snapshot): Change[] {
  const [a, b] = [leaves(before), leaves(after)]
  const was = new Map(a.map((x, i) => [ids(x.node), { ...x, i }])), now = new Set(b.map(x => ids(x.node)))
  const both = b.filter(x => was.has(ids(x.node)))
  const steady = inOrder(both.map(x => was.get(ids(x.node))!.i))
  const moved = new Set(both.filter((_, i) => !steady.has(i)).map(x => ids(x.node)))
  const out: Change[] = []
  for (const x of b) {
    const id = ids(x.node), old = was.get(id)
    if (!old) { out.push({ id, kind: 'added' }); continue }
    const [p, q] = [inlineText(old.node), inlineText(x.node)]
    if (p !== q) out.push({ id, kind: 'changed', ...compare(p, q) })
    else if (looks(old) !== looks(x)) out.push({ id, kind: 'format' })
    else if (moved.has(id)) out.push({ id, kind: 'moved' })
  }
  let last: string | null = null
  for (const x of a) {
    const id = ids(x.node)
    if (now.has(id)) last = id
    else out.push({ id, kind: 'removed', after: last, text: readable(x.node).slice(0, 4000) })
  }
  // What is in a table is compared above. Its lines and the shape of its cells belong to the table itself, and
  // cells that were merged or made wider only show there when nothing inside tells of it.
  const tables = (s: Snapshot) => new Map(blocksOf(s).filter(x => x.node.type === 'table').map(x => [ids(x.node), x.node]))
  const lines = ({ attrs: t }: Node) => JSON.stringify([t!.tpr ?? '', t!.plain ?? false])
  const told = new Set(out.map(c => c.id)), older = tables(before)
  // From the inside out, so that a table inside another speaks for both.
  for (const [id, x] of [...tables(after)].reverse()) {
    const old = older.get(id)
    if (!old) continue
    const inside = [old, x].some(t => [...walk(t)].some(b => told.has(ids(b.node))))
    if (lines(old) !== lines(x) || (!inside && canon(old) !== canon(x))) { out.push({ id, kind: 'format' }); told.add(id) }
  }
  return out
}

/** The same, in lines for the person. */
export function summarise(changes: Change[]): string[] {
  return ([['added', 'Added'], ['changed', 'Rewrote'], ['format', 'Formatted'], ['moved', 'Moved'], ['removed', 'Removed']] as const).flatMap(([kind, verb]) => {
    // An empty paragraph that went is not news.
    const n = changes.filter(c => c.kind === kind && !(kind === 'removed' && !c.text?.trim())).length
    return n ? [`${verb} ${n} paragraph${n === 1 ? '' : 's'}`] : []
  })
}

/** Numbers, dates and names that the document had and are nowhere in it now. Often they were lost by accident. */
export function lost(before: Snapshot, after: Snapshot): string[] {
  const [a, b] = [before, after].map(s => leaves(s).map(x => readable(x.node)).join('\n'))
  const pick = (s: string) => ({
    numbers: new Set(s.match(/\d(?:[\d.,:/-]*\d)?/g) ?? []),
    words: new Set((s.match(/\p{L}+/gu) ?? []).map(w => w.toLowerCase())),
  })
  const [x, y] = [pick(a), pick(b)]
  const names = new Set([...a.matchAll(/(?<=[\p{L}\p{N},;:)] )\p{Lu}[\p{L}'-]{2,}/gu)].map(m => m[0]).filter(w => !y.words.has(w.toLowerCase())))
  return [...[...x.numbers].filter(n => !y.numbers.has(n)), ...names]
}

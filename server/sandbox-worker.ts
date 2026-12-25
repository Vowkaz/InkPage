import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'
import { labels, listOf } from '../shared/look.ts'
import { blocksOf, PARTS, readable, walk } from '../shared/text.ts'
import type { Node, Part } from '../shared/types.ts'
import { line } from './context.ts'
import { changesBetween, lost, summarise } from './diff.ts'
import { Paper, tidy } from './document.ts'
import type { Job, Outcome } from './sandbox.ts'
import { PRELUDE } from './script-api.ts'

const MEMORY = 512 * 1024 * 1024

const job = workerData as Job
const { look, scriptMs: SCRIPT_MS = 30_000 } = job
const snap = structuredClone(job.snapshot)
const paper = new Paper(snap, look)
const logs: string[] = []
let replied: string | null = null

const text = (v: unknown, what: string) => { if (typeof v !== 'string' || !v) throw new Error(`${what} must be text.`); return v }
const ids = (v: unknown) => { if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string')) throw new Error('This needs the id of a block, or an array of them.'); return v as string[] }
const where = (v: any) => {
  const [key, ...more] = v && typeof v === 'object' ? Object.keys(v) : []
  if (!['before', 'after', 'start', 'end'].includes(key) || more.length || typeof v[key] !== 'string') throw new Error('The place must be { after: id }, { before: id }, { start: "body" } or { end: "body" }.')
  return v
}
const info = (node: Node, parent?: Node) => {
  const at = listOf(look, node.attrs), list = node.type === 'paragraph' ? paper.listKind(node) : null
  return { id: node.attrs!.id, type: node.type, text: readable(node), ...(node.type === 'paragraph' && { style: paper.styleName(node.attrs!.style), ...(list && { list: list.kind, level: at!.level }), ...(node.attrs!.align && { align: node.attrs!.align }) }), ...(parent && place.get(parent)) }
}
let place = new Map<Node, { table: string; row: number; column: number }>()
const cells = (root: Node | null) => { for (const { node } of walk(root)) if (node.type === 'table') node.content!.forEach((r, row) => r.content!.forEach((c, column) => place.set(c, { table: node.attrs!.id, row, column }))) }

/* eslint-disable @typescript-eslint/no-explicit-any */
const host: Record<string, (...a: any[]) => unknown> = {
  blocks: (part: Part) => {
    if (!PARTS.includes(part)) throw new Error('blocks takes "body", "header" or "footer".')
    place = new Map(); cells(snap[part])
    return [...walk(snap[part])].filter(b => b.node.attrs!.kind !== 'mark').map(b => info(b.node, b.parent))
  },
  get: id => { place = new Map(); PARTS.forEach(p => cells(snap[p])); const b = blocksOf(snap).find(b => b.node.attrs!.id === id); if (!b) throw new Error(`There is no block "${id}".`); return info(b.node, b.parent) },
  find: q => {
    const fits = typeof q === 'string' ? (s: string) => s.includes(q) : (s: string) => new RegExp(q.source, q.flags.replace(/[gy]/g, '')).test(s)
    if (typeof q === 'string') text(q, 'The text to look for')
    return blocksOf(snap).filter(b => b.node.type === 'paragraph' && fits(readable(b.node))).map(b => ({ id: b.node.attrs!.id, text: readable(b.node) }))
  },
  replace: (find, to, id) => { if (typeof to !== 'string') throw new Error('replace needs the new text as a string.'); return paper.replace(text(find, 'The text to look for'), to, id ?? undefined) },
  setText: (id, content) => paper.setText(id, content),
  insert: (at, blocks) => paper.insert(where(at), blocks),
  remove: list => paper.remove(ids(list)),
  move: (list, at) => paper.move(ids(list), where(at)),
  format: (list, looks, words) => { if (!looks || typeof looks !== 'object') throw new Error('format needs an object such as { bold: true }.'); paper.format(ids(list), looks, words === null ? undefined : text(words, 'The words')) },
  styles: () => paper.styles(),
  tableText: id => paper.tableText(id), setCell: (id, r, c, v) => paper.setCell(id, r, c, v), fillCell: (id, r, c, v) => paper.fillCell(id, r, c, v),
  insertRow: (id, at, v) => paper.insertRow(id, at, v), deleteRow: (id, at) => paper.deleteRow(id, at), insertColumn: (id, at, v) => paper.insertColumn(id, at, v), deleteColumn: (id, at) => paper.deleteColumn(id, at),
  mergeCells: (id, r, c, rows, columns) => paper.mergeCells(id, r, c, rows, columns), splitCell: (id, r, c) => paper.splitCell(id, r, c), borders: (id, kind, color) => paper.borders(id, kind, color ?? null),
  log: s => { if (logs.length < 200) logs.push(String(s).slice(0, 20_000)) },
  reply: s => { replied = String(s).slice(0, 8000) },
}

async function execute(script: string): Promise<string | null> {
  const runtime = (await getQuickJS()).newRuntime()
  runtime.setMemoryLimit(MEMORY)
  runtime.setMaxStackSize(1024 * 1024)
  const until = Date.now() + SCRIPT_MS
  runtime.setInterruptHandler(() => Date.now() > until)
  const vm = runtime.newContext()
  vm.newFunction('__host', (name, args) => {
    let out: unknown
    try {
      const key = vm.getString(name)
      if (!Object.hasOwn(host, key)) throw new Error('Not allowed.')
      out = { value: host[key](...JSON.parse(vm.getString(args))) ?? null }
    } catch (e) { out = { error: (e as Error).message } }
    return vm.newString(JSON.stringify(out))
  }).consume(f => vm.setProp(vm.global, '__host', f))
  const run = (code: string, file: string) => {
    const r = vm.evalCode(code, file)
    if (!r.error) { r.value.dispose(); return null }
    const e = r.error.consume(h => vm.dump(h)) as { name?: string; message?: string; stack?: string } | string
    if (typeof e === 'string') return e
    if (e.message === 'interrupted') return `The script ran for more than ${SCRIPT_MS / 1000} seconds.`
    const line = /script\.js:(\d+)/.exec(e.stack ?? '')?.[1]
    return `${e.name}: ${e.message}${line ? ` (line ${line})` : ''}`
  }
  // The thread ends right after this, so the interpreter's memory goes with it.
  return run(PRELUDE, 'prelude.js') ?? run(script, 'script.js')
}

let error = await execute(job.script)
let snapshot = job.snapshot
try { snapshot = tidy(snap) } catch (e) { error ??= `The result is not a valid document: ${(e as Error).message}` }
const changes = changesBetween(job.snapshot, snapshot)
const summary = summarise(changes)

/** Before and after, block by block, for Claude to check. */
function shown(): string {
  const [a, b] = [job.snapshot, snapshot].map(s => ({ paper: new Paper(s, look), nodes: new Map(blocksOf(s).map(x => [x.node.attrs!.id as string, x])), marks: new Map(PARTS.flatMap(p => (s[p] ? [...labels(s[p]!, look)] : []))) }))
  const say = (v: typeof a, id: string) => { const x = v.nodes.get(id)!; return `${x.part === 'body' ? '' : `(${x.part}) `}${line(v.paper, look, x.node, v.marks, 1500)}` }
  let room = 60_000
  const out: string[] = []
  for (const c of changes) {
    const s = c.kind === 'added' ? `added    ${say(b, c.id)}` : c.kind === 'removed' ? `removed  ${say(a, c.id)}` : c.kind === 'moved' ? `moved    ${say(b, c.id).slice(0, 200)}` : `before   ${say(a, c.id)}\n  now    ${say(b, c.id)}`
    if ((room -= s.length) < 0) { out.push(`(${changes.length - out.length} more changes not shown)`); break }
    out.push(s)
  }
  return out.join('\n')
}
const chosen = job.selection?.text.trim() ? new Set(job.selection.blocks) : null
const outside = chosen ? changes.filter(c => c.kind !== 'added' && !chosen.has(c.id)).map(c => c.id) : []
const gone = lost(job.snapshot, snapshot)
const report = [
  `<done>\n${summary.join('\n') || 'Nothing changed.'}\n</done>`,
  ...(changes.length ? [`<changes>\n${shown()}\n</changes>`] : []),
  `<no_longer_in_the_document>\n${gone.slice(0, 80).join('\n') || 'Every number and name is still there.'}\n</no_longer_in_the_document>`,
  ...(outside.length ? [`<changed_outside_the_selection>\n${outside.join(' ').slice(0, 2000)}\n</changed_outside_the_selection>`] : []),
  ...(logs.length ? [`<log>\n${logs.join('\n').slice(0, 60_000)}\n</log>`] : []),
].join('\n')
const outcome: Outcome = { error, changed: changes.length > 0, snapshot, changes, summary, report, reply: replied }
parentPort!.postMessage(outcome)

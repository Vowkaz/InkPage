import { labels, listOf } from '../shared/look.ts'
import { bordersOf } from '../shared/table.ts'
import { PARTS, readable } from '../shared/text.ts'
import type { Look, Node, Selection, Snapshot } from '../shared/types.ts'
import { Paper } from './document.ts'

/** Documents up to this many characters are shown whole. In larger ones, long paragraphs are cut. */
const WHOLE = 120_000
const LARGE = 200_000

const oneLine = (s: string) => s.replace(/\ufffc/g, '').replace(/\n/g, ' ⏎ ')

/** A block in one line: its id, what it looks like and its text. */
export function line(paper: Paper, look: Look, n: Node, marks: ReturnType<typeof labels>, max = Infinity): string {
  const id = n.attrs!.id
  if (n.type === 'locked') return `${id} [locked${n.attrs!.kind === 'contents' ? ', table of contents' : ''}] ${oneLine(n.attrs!.text).slice(0, 200)}`
  if (n.type === 'table') return `${id} [table, ${n.content!.length} rows, borders: ${bordersOf(n.attrs!.tpr ?? '', n.attrs!.plain) ?? 'mixed'}]`
  const list = listOf(look, n.attrs)
  const kind = paper.listKind(n)?.kind
  const about = [paper.styleName(n.attrs!.style), ...(kind ? [`${kind} level ${list!.level}: ${marks.get(id)?.label ?? ''}`] : []), ...(n.attrs!.align ? [n.attrs!.align] : []), ...paper.traits(id).filter(m => m !== 'run' && m !== 'font' && m !== 'size' && m !== 'color'),
    ...(n.content?.some(c => c.type === 'image') ? ['has an image'] : []), ...(n.content?.some(c => c.type === 'raw' && c.attrs!.text) ? ['has a note or field'] : []), ...(n.content?.some(c => c.type === 'hardBreak' && c.attrs!.kind === 'page') ? ['page break'] : [])]
  const text = oneLine(readable(n))
  return `${id} [${about.join(', ')}] ${text.length > max ? `${text.slice(0, max)}… (${text.length} characters)` : text}`
}

function part(paper: Paper, look: Look, root: Node, max: number, near: Set<string>): string {
  const marks = labels(root, look)
  const out: string[] = []
  const each = (list: Node[], indent: string) => {
    for (const n of list) {
      if (n.type === 'locked' && n.attrs!.kind === 'mark') continue
      if (n.type !== 'table') { out.push(indent + line(paper, look, n, marks, near.has(n.attrs!.id) ? Infinity : max)); continue }
      out.push(indent + line(paper, look, n, marks))
      n.content!.forEach((r, i) => {
        // A plain cell goes in the row. One with more in it is opened below.
        const simple = r.content!.every(c => c.content!.length === 1 && c.content![0].type === 'paragraph')
        if (simple) out.push(`${indent}  row ${i}: ${r.content!.map(c => { const p = c.content![0]; return `${p.attrs!.id} ${oneLine(readable(p)).slice(0, max)}` }).join(' | ')}`)
        else r.content!.forEach((c, j) => { out.push(`${indent}  row ${i}, column ${j}:`); each(c.content!, `${indent}    `) })
      })
    }
  }
  each(root.content ?? [], '')
  return out.join('\n')
}

/** What Claude is told about the document before it writes a script. */
export function describe(snap: Snapshot, look: Look, selection?: Selection): string {
  const paper = new Paper(snap, look)
  const near = new Set(selection?.blocks ?? [])
  const chars = PARTS.reduce((n, p) => n + (snap[p] ? readable(snap[p]!).length : 0), 0)
  const cut = chars > WHOLE
  const { page } = look
  const out = PARTS.flatMap(p => {
    const root = snap[p]
    if (!root) return p === 'body' ? [] : [`<${p}>none yet</${p}>`]
    let max = cut ? 160 : Infinity
    let text = part(paper, look, root, max, near)
    while (text.length > LARGE && max > 30) text = part(paper, look, root, max = Math.min(max, 160) / 2, near)
    return [`<${p}>\n${text.slice(0, LARGE)}${text.length > LARGE ? '\n(the rest is not shown, use blocks())' : ''}\n</${p}>`]
  })
  if (selection?.text.trim()) out.push(`<selection blocks="${selection.blocks.join(' ')}">\n${selection.text.slice(0, 20_000)}\n</selection>`)
  else if (selection?.blocks.length) out.push(`<cursor block="${selection.blocks[0]}"/>`)
  return `<document page="${Math.round(page.width)}x${Math.round(page.height)} pt" styles=${JSON.stringify(paper.styles().join(', '))}${cut ? ' cut="long paragraphs are shown only in part; read them with get(id)"' : ''}${chars ? '' : ' empty="true"'}>\n${out.join('\n')}\n</document>`
}

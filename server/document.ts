import { HIGHLIGHTS, isClause, listLook, listOf, ROLES, byRole } from '../shared/look.ts'
import { setSpace, type Space } from '../shared/para.ts'
import { pageField, RULE, signatures } from '../shared/pieces.ts'
import { schema } from '../shared/schema.ts'
import { BORDERS, type Borders, dropCellBorders, lineColor, mergeCells, setBorders, splitCell } from '../shared/table.ts'
import { inlineText, newId, PARTS, readable, walk } from '../shared/text.ts'
import type { Look, Mark, Node, Part, Snapshot } from '../shared/types.ts'

/** Checks a document that came from outside, and gives every block an id of its own. */
export function tidy(s: Snapshot): Snapshot {
  const seen = new Set<string>()
  const part = (n: Node | null): Node | null => {
    if (!n) return null
    const node = schema().nodeFromJSON(n)
    if (node.type.name !== 'doc') throw new Error('The request was not valid.')
    node.check()
    const out: Node = node.toJSON()
    for (const { node: b } of walk(out)) { if (!/^[a-z][\w-]{0,40}$/i.test(b.attrs!.id ?? '') || seen.has(b.attrs!.id)) b.attrs!.id = newId(); seen.add(b.attrs!.id) }
    return out
  }
  return { body: part(s.body)!, header: part(s.header), footer: part(s.footer) }
}

export interface Style { bold?: boolean | null; italic?: boolean | null; underline?: boolean | null; strike?: boolean | null; color?: string | null; highlight?: string | null; size?: number | null; font?: string | null; script?: string | null; link?: string | null }
export type Content = string | (string | ({ text: string } & Style) | ({ field: 'page' | 'pages' } & Style))[]
type List = 'bullet' | 'number' | 'clause'
/** Space around paragraphs, in points. */
export interface Room { lineSpacing?: number | null; spaceBefore?: number | null; spaceAfter?: number | null; indentLeft?: number | null; indentRight?: number | null; firstLine?: number | null }
export type Where = { before: string } | { after: string } | { start: Part } | { end: Part }
export type Block = Style & Room & { rule?: boolean; signatures?: string[][]; text?: Content; style?: string; list?: List | null; level?: number; restart?: boolean; align?: string; like?: string; table?: Content[][]; header?: boolean; widths?: number[]; pageBreak?: boolean }

const HEX = /^#[0-9a-f]{6}$/i
const SWITCH = ['bold', 'italic', 'underline', 'strike'] as const
/** The marks of a style, and null for those it takes away. */
function marksOf(s: Style): Map<string, Mark | null> {
  const out = new Map<string, Mark | null>()
  for (const k of SWITCH) if (s[k] !== undefined) out.set(k, s[k] ? { type: k } : null)
  const put = (k: keyof Style, type: string, ok: (v: any) => boolean, attrs: (v: any) => Record<string, unknown>, say: string) => {
    if (s[k] === undefined) return
    if (s[k] !== null && !ok(s[k])) throw new Error(`"${k}" must be ${say}, or null to remove it.`)
    out.set(type, s[k] === null ? null : { type, attrs: attrs(s[k]) })
  }
  put('color', 'color', v => HEX.test(v), v => ({ hex: v.toLowerCase() }), 'a color such as "#1a2b3c"')
  put('highlight', 'highlight', v => v in HIGHLIGHTS, v => ({ name: v }), `one of ${Object.keys(HIGHLIGHTS).join(', ')}`)
  put('size', 'size', v => typeof v === 'number' && v >= 1 && v <= 400, v => ({ pt: Math.round(v * 2) / 2 }), 'a number of points')
  put('font', 'font', v => typeof v === 'string' && /^[\p{L}\p{N} _.-]{1,60}$/u.test(v), v => ({ name: v }), 'the name of a font')
  put('script', 'script', v => v === 'super' || v === 'sub', v => ({ at: v }), '"super" or "sub"')
  put('link', 'link', v => typeof v === 'string' && /^(https?:\/\/|mailto:|tel:|#)\S+$/i.test(v), v => ({ href: v }), 'an address starting with https://, mailto: or tel:')
  return out
}
const ROOM = { lineSpacing: ['line', .5, 10], spaceBefore: ['before', 0, 500], spaceAfter: ['after', 0, 500], indentLeft: ['left', 0, 500], indentRight: ['right', 0, 500], firstLine: ['first', -500, 500] } as const
function roomOf(s: Room): Space {
  const out: Space = {}
  for (const [k, [to, min, max]] of Object.entries(ROOM)) {
    const v = s[k as keyof Room]
    if (v === undefined) continue
    if (v !== null && !(typeof v === 'number' && v >= min && v <= max)) throw new Error(`"${k}" must be a number from ${min} to ${max}, or null to remove it.`)
    out[to] = v
  }
  return out
}
const LISTS = ['bullet', 'number', 'clause']
const dress = (marks: Mark[] = [], change: Map<string, Mark | null>): Mark[] => [...marks.filter(m => !change.has(m.type)), ...[...change.values()].filter(m => m !== null)]
const mark = (n: Node, marks: Mark[]): Node => { const { marks: _, ...rest } = n; return marks.length ? { ...rest, marks } : rest }

const size = (n: Node) => (n.type === 'text' ? n.text!.length : 1)
/** Part of the content of a paragraph, by position. */
function cut(content: Node[], from: number, to: number): Node[] {
  const out: Node[] = []
  let at = 0
  for (const n of content) {
    const [a, b] = [Math.max(from - at, 0), Math.min(to - at, size(n))]
    if (a < b) out.push(n.type === 'text' ? { ...n, text: n.text!.slice(a, b) } : n)
    at += size(n)
  }
  return out
}
function glue(list: Node[]): Node[] {
  const out: Node[] = []
  for (const n of list) {
    const last = out.at(-1)
    if (n.type === 'text' && !n.text) continue
    if (n.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) out[out.length - 1] = { ...last, text: last.text! + n.text! }
    else out.push(n)
  }
  return out
}

/** Changes that scripts make to a document. Every one either works or says what is wrong. */
export class Paper {
  readonly snap: Snapshot
  private look: Look
  constructor(snap: Snapshot, look: Look) { this.snap = snap; this.look = look }

  private at(id: string) {
    for (const part of PARTS) for (const b of walk(this.snap[part])) if (b.node.attrs!.id === id) return { ...b, part }
    throw new Error(`There is no block "${id}".`)
  }
  private paragraph(id: string) {
    const b = this.at(id)
    if (b.node.type !== 'paragraph') throw new Error(`"${id}" is ${b.node.type === 'table' ? 'a table. Use table(id)' : 'locked: it can only be moved or removed'}.`)
    return b
  }

  /** The id of a style, from its id, its name or what the app calls it. */
  style(name: string): string {
    const key = name.toLowerCase().replace(/^heading(\d)$/, 'heading $1')
    const s = byRole(this.look, key) ?? this.look.styles.find(s => s.kind === 'paragraph' && (s.id === name || s.name.toLowerCase() === key))
    if (!s) throw new Error(`There is no style "${name}". Styles: ${this.styles().join(', ')}.`)
    return s.id
  }
  styles(): string[] {
    const used = new Set(PARTS.flatMap(p => [...walk(this.snap[p])].map(b => b.node.attrs!.style)))
    return [...ROLES, ...this.look.styles.filter(s => s.kind === 'paragraph' && used.has(s.id) && !ROLES.includes(s.name.toLowerCase()) && s.id !== this.look.normal).map(s => s.name)]
  }
  styleName(id: string | null): string { const s = this.look.styles.find(s => s.id === (id ?? this.look.normal)); return s ? (s.id === this.look.normal ? 'normal' : ROLES.includes(s.name.toLowerCase()) ? s.name.toLowerCase() : s.name) : id ?? 'normal' }

  /** `bullet`, `number`, or null when the paragraph is in no list. */
  listKind(n: Node): { kind: 'bullet' | 'number'; num: string; level: number } | null {
    const at = listOf(this.look, n.attrs)
    const format = at && listLook(this.look, at.num)?.levels[at.level]?.format
    return at && format ? { ...at, kind: format === 'bullet' ? 'bullet' : 'number' } : null
  }

  /** Whether a paragraph is in a list that another of this kind can go on with. */
  private fits(at: ReturnType<Paper['listKind']> | undefined, wanted: List) { return !!at && at.kind === (wanted === 'bullet' ? 'bullet' : 'number') && (wanted !== 'clause' || isClause(listLook(this.look, at.num))) }
  /** The clauses of a document count together, whatever is between them. */
  private clauses(): string | undefined {
    for (const b of walk(this.snap.body)) { const at = b.node.type === 'paragraph' ? this.listKind(b.node) : null; if (this.fits(at, 'clause')) return at!.num }
    return undefined
  }

  private runs(content: Content, base: Mark[] = []): Node[] {
    const list = Array.isArray(content) ? content : [content]
    return glue(list.flatMap(c => {
      if (typeof c === 'object' && c && 'field' in c) {
        const { field, ...style } = c
        if (field !== 'page' && field !== 'pages') throw new Error('"field" must be "page" or "pages".')
        return [mark(pageField(field), dress(base, marksOf(style)))]
      }
      const { text, ...style } = typeof c === 'object' && c ? c : { text: String(c ?? '') }
      if (typeof text !== 'string') throw new Error('Text must be a string, or an array of strings and { text, bold, ... }.')
      const marks = dress(base, marksOf(style))
      return text.replace(/\r\n?/g, '\n').split(/(\n)/).filter(Boolean).map(t => mark(t === '\n' ? { type: 'hardBreak', attrs: { kind: 'line' } } : { type: 'text', text: t }, marks))
    }))
  }

  /** Marks that all the text of a paragraph has. */
  private common(n: Node, only?: string[]): Mark[] {
    const texts = (n.content ?? []).filter(c => c.type === 'text' && c.text!.trim())
    return (texts[0]?.marks ?? []).filter(m => !['link', 'tracked'].includes(m.type) && (!only || only.includes(m.type)) && texts.every(t => t.marks?.some(x => JSON.stringify(x) === JSON.stringify(m))))
  }

  text(id: string) { return readable(this.at(id).node) }
  traits(id: string) { return this.common(this.at(id).node).map(m => m.type) }

  setText(id: string, content: Content) {
    const { node } = this.paragraph(id)
    const others = (node.content ?? []).filter(c => c.type === 'image' || c.type === 'raw')
    // Bookmarks and the like cannot be seen, and stay at the start.
    const quiet = others.filter(c => c.type === 'raw' && c.attrs!.wrap === 'paragraph' && !c.attrs!.text)
    if (quiet.length < others.length) throw new Error(`"${id}" has an image, a note or a field, which setText would delete. Use replace to change only its words.`)
    node.content = [...quiet, ...this.runs(content, this.common(node))]
  }

  /** Replaces words where they are, keeping how they look. Gives how many times. */
  replace(find: string, to: string, id?: string): number {
    if (!find) throw new Error('replace needs the text to look for.')
    const found = id ? [this.paragraph(id).node] : PARTS.flatMap(p => [...walk(this.snap[p])].map(b => b.node).filter(n => n.type === 'paragraph'))
    let count = 0
    for (const n of found) {
      const text = inlineText(n)
      const content = n.content ?? []
      const out: Node[] = []
      let from = 0
      for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, from)) {
        const old = cut(content, at, at + find.length)
        out.push(...cut(content, from, at), ...this.runs(to, old.find(x => x.type === 'text')?.marks ?? []))
        from = at + find.length
        count++
      }
      if (from) n.content = glue([...out, ...cut(content, from, text.length)])
    }
    return count
  }

  private place(where: Where): { list: Node[]; index: number; near: Node | undefined } {
    if ('start' in where || 'end' in where) {
      const part = 'start' in where ? where.start : where.end
      if (!PARTS.includes(part)) throw new Error('The place must be "body", "header" or "footer".')
      const root = this.snap[part] ??= { type: 'doc', content: [] }
      const list = root.content ??= []
      return { list, index: 'start' in where ? 0 : list.length, near: 'start' in where ? list[0] : list.at(-1) }
    }
    const id = 'before' in where ? where.before : where.after
    const b = this.at(id)
    return { list: b.parent.content!, index: b.index + ('after' in where ? 1 : 0), near: b.node }
  }

  /** The paragraph a new one takes its looks from: the closest with the same style and the same kind of list. */
  private model(near: Node | undefined, style: string | undefined, list: string | null): Node | undefined {
    const all = PARTS.flatMap(p => [...walk(this.snap[p])].map(b => b.node).filter(n => n.type === 'paragraph'))
    const at = near ? Math.max(0, all.indexOf(near)) : 0
    const fits = (n: Node) => inlineText(n).trim() && (style === undefined || (n.attrs!.style ?? this.look.normal) === style) && (this.listKind(n)?.kind ?? null) === list
    for (let d = 0; d < all.length; d++) for (const n of [all[at - d], all[at + d]]) if (n && fits(n)) return n
    return undefined
  }

  insert(where: Where, blocks: Block[]): string[] {
    const { list, index, near } = this.place(where)
    let fresh: string | undefined, clause: string | undefined
    const made = blocks.map((b): Node => {
      if (b.table) return this.newTable(b)
      if (b.signatures) {
        if (!Array.isArray(b.signatures) || !b.signatures.length || b.signatures.some(p => !Array.isArray(p) || p.some(l => typeof l !== 'string'))) throw new Error('"signatures" must be an array with the lines of each person: [["Ana Souza", "CPF 000"], ["Client"]].')
        return signatures(b.signatures, this.room())
      }
      if (b.rule) return { type: 'paragraph', attrs: { id: newId(), ppr: RULE } }
      if (b.pageBreak) return { type: 'paragraph', attrs: { id: newId() }, content: [{ type: 'hardBreak', attrs: { kind: 'page' } }] }
      const like = b.like ? this.paragraph(b.like).node : undefined
      const wanted = b.list ?? null
      if (wanted && !LISTS.includes(wanted)) throw new Error('"list" must be "bullet", "number" or "clause".')
      const style = b.style !== undefined ? this.style(b.style) : undefined
      const from = like ?? this.model(near, style ?? (wanted ? undefined : this.look.normal), wanted === 'clause' ? 'number' : wanted)
      const attrs: Record<string, any> = { id: newId(), style: style ?? from?.attrs!.style ?? null, align: from?.attrs!.align ?? null, ppr: (from?.attrs!.ppr ?? '').replace(/<w:pageBreakBefore[^>]*>/g, '') }
      if (like && !wanted) { attrs.num = like.attrs!.num; attrs.level = like.attrs!.level }
      if (wanted) {
        const beside = near && this.listKind(near)
        // Next to a list of the same kind, it goes on with that list.
        const goes = !b.restart && (wanted === 'clause' ? clause ?? this.clauses() : fresh ?? (beside && this.fits(beside, wanted) ? beside.num : undefined))
        attrs.num = wanted === 'bullet' ? ([beside, from && this.listKind(from)].find(l => l?.kind === 'bullet')?.num ?? 'bullet') : goes || `${wanted}:${newId()}`
        if (wanted === 'clause') clause = attrs.num
        if (wanted === 'number') fresh = attrs.num
        attrs.level = this.level(b.level ?? 0)
      } else fresh = undefined
      if (b.align !== undefined) attrs.align = this.align(b.align)
      attrs.ppr = setSpace(attrs.ppr, roomOf(b))
      const base = from ? this.common(from, like ? undefined : ['run', 'font', 'size', 'color']) : []
      return { type: 'paragraph', attrs, content: this.runs(b.text ?? '', dress(base, marksOf(pickStyle(b)))) }
    })
    // An empty document has one empty paragraph, which only holds the place.
    const only = list.length === 1 && list[0].type === 'paragraph' && !list[0].content?.length && !list[0].attrs!.sect
    if (only && ('start' in where || 'end' in where)) list.splice(0, 1, ...made)
    else list.splice(index, 0, ...made)
    return made.map(n => n.attrs!.id)
  }

  private align(v: unknown) { if (v !== null && !['left', 'center', 'right', 'justify'].includes(v as string)) throw new Error('"align" must be "left", "center", "right" or "justify".'); return v }

  private level(v: number) { if (!Number.isInteger(v) || v < 0 || v > 8) throw new Error('"level" must be a whole number from 0 to 8.'); return v }

  /** The width between the margins, in pixels. */
  private room() { const { width, left, right } = this.look.page; return (width - left - right) * 4 / 3 }

  private newTable(b: Block): Node {
    const rows = b.table!
    const columns = Math.max(0, ...rows.map(r => (Array.isArray(r) ? r.length : 0)))
    if (!columns) throw new Error('A table needs rows with cells: [["Item", "Price"], ["Pen", "10"]].')
    const room = this.room()
    const parts = b.widths?.length === columns && b.widths.every(w => w > 0) ? b.widths : Array(columns).fill(1)
    const all = parts.reduce((x, y) => x + y, 0)
    return { type: 'table', attrs: { id: newId() }, content: rows.map((r, i) => ({ type: 'tableRow', attrs: { rpr: i === 0 && b.header !== false ? '<w:tblHeader/>' : '' }, content: Array.from({ length: columns }, (_, c) => ({
      type: 'tableCell', attrs: { colwidth: [Math.round(room * parts[c] / all)], ...(i === 0 && b.header !== false && { fill: '#eceef6' }) },
      content: [{ type: 'paragraph', attrs: { id: newId(), ppr: '<w:spacing w:before="40" w:after="40"/>' }, content: this.runs(r[c] ?? '', i === 0 && b.header !== false ? [{ type: 'bold' }] : []) }],
    })) })) }
  }

  remove(ids: string[]) {
    for (const id of ids) {
      const { parent, index, node } = this.at(id)
      parent.content!.splice(index, 1)
      // The end of a section goes with the text before it, or its page size would be lost.
      const before = parent.content![index - 1]
      if (node.attrs!.sect && before?.type === 'paragraph' && !before.attrs!.sect) before.attrs!.sect = node.attrs!.sect
      if (!parent.content!.length) parent.content!.push({ type: 'paragraph', attrs: { id: newId() }, content: [] })
    }
  }

  move(ids: string[], where: Where) {
    const taken = [...new Set(ids)].map(id => this.at(id))
    const going = new Set(taken.flatMap(t => [t.node, ...[...walk(t.node)].map(b => b.node)]).map(n => n.attrs!.id))
    if (('before' in where && going.has(where.before)) || ('after' in where && going.has(where.after))) throw new Error('A block cannot be moved next to itself or into itself.')
    // Checked before anything is taken out, or a wrong place would lose the blocks.
    this.place(where)
    for (const t of taken) if ('id' in (t.parent.attrs ?? {})) throw new Error('That block cannot be moved.')
    for (const { node, parent } of taken) { parent.content!.splice(parent.content!.indexOf(node), 1); if (!parent.content!.length) parent.content!.push({ type: 'paragraph', attrs: { id: newId() }, content: [] }) }
    const { list, index } = this.place(where)
    list.splice(index, 0, ...taken.map(t => t.node))
  }

  /** Looks of whole paragraphs, or only of some words in them. */
  format(ids: string[], f: Style & Room & { style?: string; align?: string | null; list?: List | null; level?: number; restart?: boolean }, words?: string) {
    const change = marksOf(pickStyle(f)), space = roomOf(f)
    if (f.list && !LISTS.includes(f.list)) throw new Error('"list" must be "bullet", "number" or "clause".')
    let shared: string | undefined
    for (const id of ids) {
      const { node: n, parent, index } = this.paragraph(id)
      if (words !== undefined) {
        const text = inlineText(n), content = n.content ?? []
        if (!text.includes(words)) throw new Error(`"${id}" does not have the text "${words}".`)
        const out: Node[] = []
        let from = 0
        for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, from)) { from = at + words.length; out.push(...cut(content, out.reduce((a, x) => a + size(x), 0), at), ...cut(content, at, from).map(x => mark(x, dress(x.marks, change)))) }
        n.content = glue([...out, ...cut(content, from, text.length)])
        continue
      }
      if (change.size) n.content = glue((n.content ?? []).map(c => mark(c, dress(c.marks, change))))
      if (f.style !== undefined) n.attrs!.style = this.style(f.style)
      if (f.align !== undefined) n.attrs!.align = this.align(f.align)
      if (Object.keys(space).length) n.attrs!.ppr = setSpace(n.attrs!.ppr ?? '', space)
      if (f.list === null) { n.attrs!.num = this.look.styles.find(s => s.id === (n.attrs!.style ?? this.look.normal))?.num ? '0' : null; n.attrs!.level = 0 }
      else if (f.list) {
        const before = parent.content![index - 1], beside = before?.type === 'paragraph' ? this.listKind(before) : null
        const goes = f.restart ? undefined : f.list === 'clause' ? this.clauses() : beside && this.fits(beside, f.list) ? beside.num : undefined
        shared ??= f.list === 'bullet' ? 'bullet' : goes ?? `${f.list}:${newId()}`
        n.attrs!.num = shared
      }
      if (f.level !== undefined) {
        n.attrs!.level = this.level(f.level)
        n.attrs!.num ??= this.listKind(n)?.num ?? null
      }
    }
  }

  private table(id: string): Node { const { node } = this.at(id); if (node.type !== 'table') throw new Error(`"${id}" is not a table.`); return node }
  tableText(id: string): string[][] { return this.table(id).content!.map(r => r.content!.map(c => readable(c))) }
  private cell(id: string, r: number, c: number): Node { const x = this.table(id).content![r]?.content?.[c]; if (!x) throw new Error(`Table "${id}" has no cell at row ${r}, column ${c}. They start at 0.`); return x }
  setCell(id: string, r: number, c: number, content: Content) {
    const cell = this.cell(id, r, c)
    const first = cell.content!.find(n => n.type === 'paragraph')
    if (!first) throw new Error('That cell has no text to change.')
    if (cell.content!.some(n => n !== first && n.type === 'paragraph' && n.content?.some(c => c.type === 'image' || c.type === 'raw'))) throw new Error('That cell has an image, a note or a field, which set would delete. Use replace to change only its words.')
    this.setText(first.attrs!.id, content)
    // What the cell says is the new text, so its other paragraphs go. Anything else in it stays.
    cell.content = cell.content!.filter(n => n === first || n.type !== 'paragraph')
  }
  fillCell(id: string, r: number, c: number, color: string | null) { if (color !== null && !HEX.test(color)) throw new Error('The color must be like "#ffee00", or null.'); this.cell(id, r, c).attrs!.fill = color }
  mergeCells(id: string, r: number, c: number, rows: number, columns: number) { mergeCells(this.table(id), r, c, r + rows, c + columns) }
  splitCell(id: string, r: number, c: number) { splitCell(this.table(id), r, c, newId) }
  borders(id: string, kind: Borders, color: string | null) {
    const t = this.table(id)
    if (!BORDERS.includes(kind)) throw new Error('The borders must be "all", "outline", "horizontal" or "none".')
    if (color !== null && !HEX.test(color)) throw new Error('The color must be like "#ffee00", or null.')
    t.attrs!.tpr = setBorders(t.attrs!.tpr ?? '', kind, color ?? lineColor(t.attrs!.tpr ?? ''))
    t.attrs!.plain = kind === 'none'
    for (const row of t.content!) for (const cell of row.content!) cell.attrs = { ...cell.attrs, cpr: dropCellBorders(cell.attrs?.cpr ?? '') }
  }
  private even(t: Node) { if (t.content!.some(r => r.content!.some(c => (c.attrs?.rowspan ?? 1) > 1 || (c.attrs?.colspan ?? 1) > 1))) throw new Error('This table has merged cells, so its rows and columns cannot be added or removed.') }
  private copy(cell: Node, content: Content): Node {
    const p = cell.content!.find(n => n.type === 'paragraph')
    return { type: 'tableCell', attrs: { ...cell.attrs }, content: [{ type: 'paragraph', attrs: { ...p?.attrs, sect: null, id: newId() }, content: this.runs(content, p ? this.common(p) : []) }] }
  }
  insertRow(id: string, at: number, values: Content[]) {
    const t = this.table(id), rows = t.content!
    this.even(t)
    if (!Number.isInteger(at) || at < 0 || at > rows.length) throw new Error(`The row must be from 0 to ${rows.length}.`)
    // A new row looks like the one above it, unless that is the header.
    const model = rows[at > 1 || rows.length === 1 ? at - 1 : Math.min(1, rows.length - 1)]
    rows.splice(at, 0, { type: 'tableRow', attrs: { rpr: String(model.attrs?.rpr ?? '').replace(/<w:tblHeader[^>]*>/g, '') }, content: model.content!.map((c, i) => this.copy(c, values[i] ?? '')) })
  }
  deleteRow(id: string, at: number) { const t = this.table(id); this.even(t); if (!t.content![at]) throw new Error(`There is no row ${at}.`); if (t.content!.length === 1) this.remove([id]); else t.content!.splice(at, 1) }
  insertColumn(id: string, at: number, values: Content[]) {
    const t = this.table(id), width = t.content![0].content!.length
    this.even(t)
    if (!Number.isInteger(at) || at < 0 || at > width) throw new Error(`The column must be from 0 to ${width}.`)
    t.content!.forEach((r, i) => {
      r.content!.splice(at, 0, this.copy(r.content![Math.max(0, at - 1)], values[i] ?? ''))
      // The table keeps its width.
      for (const c of r.content!) if (c.attrs?.colwidth) c.attrs.colwidth = c.attrs.colwidth.map((w: number) => Math.round(w * width / (width + 1)))
    })
  }
  deleteColumn(id: string, at: number) { const t = this.table(id); this.even(t); if (!t.content![0].content![at]) throw new Error(`There is no column ${at}.`); if (t.content![0].content!.length === 1) this.remove([id]); else for (const r of t.content!) r.content!.splice(at, 1) }
}

const pickStyle = (b: Style): Style => Object.fromEntries((['bold', 'italic', 'underline', 'strike', 'color', 'highlight', 'size', 'font', 'script', 'link'] as const).filter(k => b[k] !== undefined).map(k => [k, b[k]]))

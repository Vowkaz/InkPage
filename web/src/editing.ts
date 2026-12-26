import { type Editor, Extension, InputRule } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, NodeSelection, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { CellSelection, selectedRect, TableMap } from '@tiptap/pm/tables'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { fixIds } from '../../shared/ids.ts'
import { isCorner, placeOf, spots } from '../../shared/image.ts'
import { byRole, isClause, labels, listLook, listOf, paraCss, runCss } from '../../shared/look.ts'
import { setSpace, type Space } from '../../shared/para.ts'
import { type Borders, bordersOf, dropCellBorders, evenColumns, lineColor, mergeCells, setBorders, setStand, splitCell, type Stand, standOf } from '../../shared/table.ts'
import { newId } from '../../shared/text.ts'
import type { Change, Css, Look, Node, Person, Selection } from '../../shared/types.ts'

/* What the editor does beyond what Tiptap brings: lists as Word keeps them, ids, and what is drawn over the text. */

const drop = (xml: string, ...names: string[]) => names.reduce((x, n) => x.replace(new RegExp(`<w:${n}(?=[ />])[^>]*/>`, 'g'), ''), xml)
const isParagraph = (n: PMNode) => n.type.name === 'paragraph'
/** The outline only, which is all that counting lists needs. */
const outline = (n: PMNode): Node => ({ type: n.type.name, attrs: n.attrs, ...(!isParagraph(n) && { content: n.children.map(outline) }) })

export function paragraphs(state: Pick<EditorState, 'doc' | 'selection'>): { node: PMNode; pos: number }[] {
  const out = new Map<number, PMNode>()
  for (const r of state.selection.ranges) state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, pos) => { if (isParagraph(node)) out.set(pos, node); return !isParagraph(node) })
  return [...out].map(([pos, node]) => ({ node, pos }))
}

/* Lists */

export type ListKind = 'bullet' | 'number' | 'clause'
export function listKind(look: Look, attrs: Record<string, any>): ListKind | null {
  const at = listOf(look, attrs)
  const list = at && listLook(look, at.num), level = list?.levels[at!.level]
  return level ? (level.format === 'bullet' ? 'bullet' : isClause(list!) ? 'clause' : 'number') : null
}
/** A style can put a paragraph in a list by itself, and `0` takes it out. */
const none = (look: Look, attrs: Record<string, any>) => ({ num: look.styles.find(s => s.id === (attrs.style ?? look.normal))?.num ? '0' : null, level: 0 })

export function toggleList(state: EditorState, tr: Transaction, look: Look, kind: ListKind) {
  const list = paragraphs(state)
  if (list.every(p => listKind(look, p.node.attrs) === kind)) { for (const { node, pos } of list) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...none(look, node.attrs) }); return tr }
  const before = list.length ? state.doc.resolve(list[0].pos).nodeBefore : null
  let goesOn = before && isParagraph(before) && listKind(look, before.attrs) === kind ? listOf(look, before.attrs)!.num : null
  // The clauses of a document count together, whatever is between them.
  if (kind === 'clause') state.doc.descendants(n => { if (!goesOn && isParagraph(n) && listKind(look, n.attrs) === kind) goesOn = listOf(look, n.attrs)!.num; return !goesOn && !isParagraph(n) })
  const num = goesOn ?? (kind === 'bullet' ? 'bullet' : `${kind}:${newId()}`)
  for (const { node, pos } of list) tr.setNodeMarkup(pos, undefined, { ...node.attrs, num, level: node.attrs.level ?? 0, ppr: drop(node.attrs.ppr, 'ind') })
  return tr
}
export function shiftLevel(state: EditorState, tr: Transaction, look: Look, by: number) {
  for (const { node, pos } of paragraphs(state)) {
    const at = listOf(look, node.attrs)
    if (at) tr.setNodeMarkup(pos, undefined, { ...node.attrs, num: at.num, level: Math.max(0, Math.min(8, at.level + by)), ppr: drop(node.attrs.ppr, 'ind') })
  }
  return tr
}

/* Styles */

/** What the whole paragraph was given by hand goes away, or the new style would not show. A word in bold stays. */
const DRESS = ['bold', 'italic', 'size', 'color', 'font']
export function setStyle(state: EditorState, tr: Transaction, look: Look, id: string) {
  for (const { node, pos } of paragraphs(state)) {
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, style: id })
    const texts = node.children.filter(c => c.isText)
    const [from, to] = [pos + 1, pos + 1 + node.content.size]
    for (const name of DRESS) if (texts.length && texts.every(c => c.marks.some(m => m.type.name === name))) tr.removeMark(from, to, state.schema.marks[name])
    const sized = texts.length && texts.every(c => /<w:(sz|color|rFonts|b)[ />]/.test(c.marks.find(m => m.type.name === 'run')?.attrs.xml ?? ''))
    if (sized) node.forEach((c, at) => {
      const run = c.marks.find(m => m.type.name === 'run')
      if (!run) return
      const xml = drop(run.attrs.xml, 'sz', 'szCs', 'color', 'rFonts', 'b', 'bCs')
      tr.removeMark(from + at, from + at + c.nodeSize, run)
      if (xml) tr.addMark(from + at, from + at + c.nodeSize, run.type.create({ xml }))
    })
  }
  return tr
}
export function clearFormat(state: EditorState, tr: Transaction) {
  const { empty, ranges, $from } = state.selection
  const spans = empty ? [[$from.start(), $from.end()]] : ranges.map(r => [r.$from.pos, r.$to.pos])
  for (const [from, to] of spans) for (const name of [...DRESS, 'underline', 'strike', 'highlight', 'script', 'run']) tr.removeMark(from, to, state.schema.marks[name])
  return tr.setStoredMarks([])
}
/** The font, the size and the colour of the text at the cursor, wherever they come from. */
export function dressAt(state: EditorState, look: Look): { font: string; size: number; color: string | null } {
  const { $from, empty, from } = state.selection
  const marks = state.storedMarks ?? (empty ? $from.marks() : state.doc.nodeAt(from)?.marks ?? $from.marks())
  const own = (name: string) => marks.find(m => m.type.name === name)?.attrs
  const run = runCss(own('run')?.xml ?? '', look.fonts)
  const style = look.styles.find(s => s.id === ($from.parent.attrs.style ?? look.normal))?.css ?? {}
  return { font: own('font')?.name ?? run.font ?? style.font ?? look.base.font ?? '', size: own('size')?.pt ?? run.size ?? style.size ?? look.base.size ?? 11, color: own('color')?.hex ?? run.color ?? style.color ?? look.base.color ?? null }
}

/* Space and indents */

export function setRoom(state: EditorState, tr: Transaction, space: Space) {
  for (const { node, pos } of paragraphs(state)) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ppr: setSpace(node.attrs.ppr, space) })
  return tr
}
/** The space and the indents at the cursor, wherever they come from. */
export function roomAt(state: EditorState, look: Look): Css {
  const { attrs } = paragraphs(state)[0]?.node ?? state.selection.$from.parent
  return { ...look.base, ...look.styles.find(s => s.id === (attrs.style ?? look.normal))?.css, ...paraCss(attrs.ppr ?? '') }
}

/* Blocks and tables */

/** Puts blocks after the paragraph of the cursor, or in its place when it is empty. The cursor goes after them, or into the first. */
export function insertBlocks(state: EditorState, tr: Transaction, blocks: Node[], into = false) {
  const { $to } = state.selection
  const p = $to.parent, inText = isParagraph(p)
  const end = inText ? $to.after() : $to.pos
  const start = inText && !p.content.size && !p.attrs.sect ? $to.before() : end
  const made = blocks.map(b => state.schema.nodeFromJSON(b))
  const next = state.doc.resolve(end).nodeAfter
  const ready = next && isParagraph(next) && !next.content.size
  tr.replaceWith(start, end, [...made, ...(ready ? [] : [state.schema.nodes.paragraph.create({ id: newId() })])])
  const at = into ? start : start + made.reduce((n, b) => n + b.nodeSize, 0)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1))).scrollIntoView()
}

/** The table around the cursor and the cell it is in. */
export function tableAt(state: EditorState) {
  const { $from } = state.selection
  let cell: PMNode | null = null
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d)
    if (node.type.name === 'tableCell') cell ??= node
    if (node.type.name !== 'table') continue
    const { tpr, plain } = node.attrs, attrs = cell?.attrs ?? {}
    return { node, pos: $from.before(d), fill: (attrs.fill ?? null) as string | null, borders: bordersOf(tpr, plain), line: lineColor(tpr), stand: standOf(attrs.cpr ?? ''),
      canMerge: state.selection instanceof CellSelection && state.selection.ranges.length > 1, canSplit: attrs.colspan > 1 || attrs.rowspan > 1 }
  }
  return null
}
export function drawBorders(state: EditorState, tr: Transaction, kind: Borders, color?: string) {
  const t = tableAt(state)
  if (!t) return tr
  tr.setNodeMarkup(t.pos, undefined, { ...t.node.attrs, tpr: setBorders(t.node.attrs.tpr, kind, color), plain: kind === 'none' })
  t.node.forEach((row, r) => row.forEach((cell, c) => { if (cell.attrs.cpr) tr.setNodeMarkup(t.pos + 1 + r + 1 + c, undefined, { ...cell.attrs, cpr: dropCellBorders(cell.attrs.cpr) }) }))
  return tr
}
/** Merges the selected cells, or splits the one of the cursor. */
export function joinCells(state: EditorState, tr: Transaction, how: 'merge' | 'split') {
  const t = tableAt(state)
  if (!t || !(how === 'merge' ? t.canMerge : t.canSplit)) return tr
  const { top, left, bottom, right } = selectedRect(state)
  const table: Node = structuredClone(t.node.toJSON())
  try { if (how === 'merge') mergeCells(table, top, left, bottom, right); else splitCell(table, top, left, newId) } catch { return tr }
  const made = state.schema.nodeFromJSON(table), map = TableMap.get(made)
  tr.replaceWith(t.pos, t.pos + t.node.nodeSize, made)
  return tr.setSelection(TextSelection.near(tr.doc.resolve(t.pos + 2 + map.map[top * map.width + left])))
}

/** Where the text stands in the selected cells, or in the one of the cursor. */
export function standCells(state: EditorState, tr: Transaction, to: Stand) {
  const set = (cell: PMNode, pos: number) => { tr.setNodeAttribute(pos, 'cpr', setStand(cell.attrs.cpr ?? '', to)) }
  if (state.selection instanceof CellSelection) { state.selection.forEachCell(set); return tr }
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'tableCell') { set($from.node(d), $from.before(d)); break }
  return tr
}
export function evenTable(state: EditorState, tr: Transaction) {
  const t = tableAt(state)
  if (!t) return tr
  const table: Node = structuredClone(t.node.toJSON())
  evenColumns(table)
  t.node.forEach((row, r, i) => row.forEach((_, c, j) => { tr.setNodeAttribute(t.pos + 1 + r + 1 + c, 'colwidth', table.content![i].content![j].attrs!.colwidth) }))
  return tr
}

/* Images */

export function imageAt(state: EditorState): { node: PMNode; pos: number } | null {
  const s = state.selection
  return s instanceof NodeSelection && s.node.type.name === 'image' ? { node: s.node, pos: s.from } : null
}
/** Changes the selected image, which stays selected. */
export function setImage(state: EditorState, tr: Transaction, attrs: Record<string, unknown>) {
  const image = imageAt(state)
  if (image) for (const [k, v] of Object.entries(attrs)) tr.setNodeAttribute(image.pos, k, v)
  return tr
}
/** A size with this width and the shape the image has now. */
export const scaled = (n: { attrs: Record<string, any> }, width: number) => {
  const w = Math.max(16, Math.min(2100, Math.round(width)))
  return { width: w, height: Math.max(1, Math.round(w * (n.attrs.height || n.attrs.width || 1) / (n.attrs.width || 1))) }
}

/** A new paragraph after Enter: its own page break and the looks of a heading do not go with it. */
export function afterSplit(tr: Transaction, look: Look, atEnd: boolean) {
  const { $from } = tr.selection
  const a = $from.parent.attrs
  const style = look.styles.find(s => s.id === (a.style ?? look.normal))
  // Some files do not say what follows a heading. Nobody writes two in a row.
  const after = style?.next ?? (style?.level ? look.normal : undefined)
  const next = atEnd && after && after !== style!.id ? after : null
  tr.setNodeMarkup($from.before(), undefined, next ? { ...a, style: next, ppr: '', align: null, num: null, level: 0 } : { ...a, ppr: drop(a.ppr, 'pageBreakBefore') })
  if (next) tr.setStoredMarks([])
  return tr
}

/** Ids stay unique. After a split the one with the text keeps its id, and the end of a section stays with the last. */
export const uniqueIds = (state: EditorState): Transaction | null => fixIds(state.doc, () => state.tr)

/* What is drawn over the text */

export const marksKey = new PluginKey<DecorationSet>('changes')
export const cursorsKey = new PluginKey<DecorationSet>('cursors')
export const findKey = new PluginKey<{ query: string; at: number; hits: [number, number][] }>('find')

/** Where the others are. Their text may be ahead of their place, so a place past the end is the end. */
export function drawCursors(doc: PMNode, people: Person[], name: (p: Person) => string): DecorationSet {
  return DecorationSet.create(doc, people.flatMap(p => {
    const [from, to] = [p.at!.from, p.at!.to].map(x => Math.min(x, doc.content.size)), who = { 'data-person': String((p.n - 1) % 6 + 1) }
    const caret = () => {
      const dom = document.createElement('span')
      dom.className = 'caret'
      dom.dataset.person = who['data-person']
      dom.appendChild(document.createElement('span')).textContent = name(p)
      return dom
    }
    return [Decoration.widget(to, caret, { side: 1, key: `${p.n} ${name(p)}`, ignoreSelection: true }), ...(from < to ? [Decoration.inline(from, to, { class: 'held', ...who })] : [])]
  }))
}

function drawLabels(doc: PMNode, look: Look, start: string): DecorationSet {
  const all = labels(outline(doc), look)
  const out: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!isParagraph(node)) return true
    const l = all.get(node.attrs.id)
    if (l) {
      const indent = paraCss(node.attrs.ppr).left === undefined ? `margin-left:${l.left}pt;text-indent:${-l.hanging}pt;` : ''
      out.push(Decoration.node(pos, pos + node.nodeSize, { 'data-label': l.label, style: `${indent}--hang:${l.hanging}pt` }))
    }
    return false
  })
  const only = doc.childCount === 1 && doc.firstChild!
  if (start && only && isParagraph(only) && !only.content.size) out.push(Decoration.node(0, only.nodeSize, { class: 'blank', 'data-start': start }))
  return DecorationSet.create(doc, out)
}

/** Images beside the text or in a corner. The space of one in a corner is kept, so that the text goes around it. */
export function drawPlaces(doc: PMNode, look: Look, corners: boolean, names: Record<string, string>): DecorationSet {
  const at = new Map<string, number>()
  let any = false
  doc.descendants((node, pos) => {
    if (isParagraph(node)) at.set(node.attrs.id, pos)
    if (node.type.name === 'image' && placeOf(node.attrs) !== 'inline') any = true
    return true
  })
  if (!any) return DecorationSet.empty
  const out: Decoration[] = []
  const room = (look.page.width - look.page.left - look.page.right) * 4 / 3
  let below = 0
  const hold = (pos: number, side: number, css: string, name: string) => out.push(Decoration.widget(pos, () => {
    const el = document.createElement('div')
    el.className = `hold ${name}`
    el.contentEditable = 'false'
    el.style.cssText = css
    return el
  }, { side, ignoreSelection: true, key: `${name}-${css}` }))
  for (const { id, index, place, there } of spots(doc.toJSON(), look.page, corners)) {
    const start = at.get(id)
    if (start === undefined) continue
    const p = doc.nodeAt(start)!
    let pos = start + 1
    for (let i = 0; i < index; i++) pos += p.child(i).nodeSize
    const { width, height } = p.child(index).attrs
    const w = Math.min(width ?? 300, room), h = Math.round((height ?? 200) * w / (width ?? 300))
    out.push(Decoration.node(pos, pos + 1, there ? { class: `corner ${place}` } : { class: `beside ${place.endsWith('left') ? 'left' : 'right'}`, ...(corners && isCorner(place) && { 'data-tag': names[place] }) }))
    if (there && place.startsWith('top')) hold(0, -10, `width:${w}px;height:${h}px`, place)
    else if (there) below = Math.max(below, h)
  }
  if (below) hold(doc.content.size, 10, `height:${below}px`, 'below')
  return DecorationSet.create(doc, out)
}

function gone(text: string, title: string, block: boolean) {
  return () => {
    const el = document.createElement(block ? 'div' : 'span')
    el.className = 'gone'
    el.contentEditable = 'false'
    const button = el.appendChild(document.createElement('button'))
    Object.assign(button, { type: 'button', title, textContent: '[-]', onclick: () => { const on = el.classList.toggle('open'); button.setAttribute('aria-expanded', String(on)) } })
    button.setAttribute('aria-label', title)
    button.setAttribute('aria-expanded', 'false')
    el.appendChild(document.createElement('del')).textContent = text.replaceAll('\ufffc', ' ')
    return el
  }
}
/** New text in yellow, and a button where text is gone. The part is told by the id, for what is no longer there. */
export function drawChanges(doc: PMNode, changes: Change[], part: string, title: string): DecorationSet {
  const at = new Map<string, { node: PMNode; pos: number }>()
  doc.descendants((node, pos) => { if (node.attrs.id) at.set(node.attrs.id, { node, pos }); return !isParagraph(node) })
  const out: Decoration[] = []
  const widget = (pos: number, text: string, block: boolean, side: number) => out.push(Decoration.widget(pos, gone(text, title, block), { side, stopEvent: () => true, ignoreSelection: true, key: `${pos}-${side}-${text}` }))
  changes.forEach((c, i) => {
    if (c.kind === 'removed') {
      const before = c.after ? at.get(c.after) : undefined
      if (!before && (c.after || (/^h/.test(c.id) ? 'header' : /^f/.test(c.id) ? 'footer' : 'body') !== part)) return
      widget(before ? before.pos + before.node.nodeSize : 0, c.text ?? '', true, -1000 + i)
      return
    }
    const found = at.get(c.id)
    if (!found) return
    const { node, pos } = found, start = pos + 1, size = node.content.size
    if (!isParagraph(node) || c.kind === 'format' || c.kind === 'moved' || (c.kind === 'added' && !size)) { out.push(Decoration.node(pos, pos + node.nodeSize, { class: 'touched' })); return }
    for (const [a, b] of c.kind === 'added' ? [[0, size]] : c.ranges ?? []) if (a < Math.min(b, size)) out.push(Decoration.inline(start + a, start + Math.min(b, size), { class: 'new' }))
    c.gone?.forEach((g, j) => widget(start + Math.min(g.at, size), g.text, false, -100 + j))
  })
  return DecorationSet.create(doc, out)
}

export function search(doc: PMNode, query: string): [number, number][] {
  if (!query) return []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const out: [number, number][] = []
  doc.descendants((node, pos) => {
    if (!isParagraph(node)) return true
    const text = node.textBetween(0, node.content.size, undefined, '\ufffc')
    for (const m of text.matchAll(pattern)) out.push([pos + 1 + m.index, pos + 1 + m.index + m[0].length])
    return false
  })
  return out
}

export interface InkOptions {
  look: Look
  part: string
  start: string
  gone: string
  undo: () => void
  redo: () => void
  link: () => void
  find: () => void
  images: (files: File[], pos?: number) => void
  /** The names of the places of an image. */
  places: Record<string, string>
  /** Opens the menu of what is selected. */
  menu: (at: { x: number; y: number }) => void
}
const pictures = (d: DataTransfer | null) => [...(d?.files ?? [])].filter(f => f.type.startsWith('image/'))

export const Ink = Extension.create<InkOptions>({
  name: 'ink',
  // Above the keys of the core. Inside a table Tab is left to it.
  priority: 110,
  addKeyboardShortcuts() {
    const { editor, options: o } = this
    const change = (f: (state: EditorState, tr: Transaction) => unknown) => editor.commands.command(({ state, tr }) => { f(state, tr); return true })
    const at = () => { const { $from, empty } = editor.state.selection; return { p: $from.parent, offset: $from.parentOffset, empty, listed: isParagraph($from.parent) && !!listKind(o.look, $from.parent.attrs) } }
    const style = (role: string) => () => { const s = byRole(o.look, role); return !!s && change((state, tr) => setStyle(state, tr, o.look, s.id)) }
    return {
      Enter: () => {
        const { p, offset, empty, listed } = at()
        if (!isParagraph(p) || !(editor.state.selection instanceof TextSelection)) return false
        if (listed && empty && !p.content.size) return change((s, tr) => (p.attrs.level ? shiftLevel(s, tr, o.look, -1) : tr.setNodeMarkup(s.selection.$from.before(), undefined, { ...p.attrs, ...none(o.look, p.attrs) })))
        const atEnd = empty && offset === p.content.size && offset > 0
        return editor.chain().splitBlock().command(({ tr }) => { afterSplit(tr, o.look, atEnd); return true }).scrollIntoView().run()
      },
      Backspace: () => { const { p, offset, empty, listed } = at(); return listed && empty && !offset && change((s, tr) => tr.setNodeMarkup(s.selection.$from.before(), undefined, { ...p.attrs, ...none(o.look, p.attrs) })) },
      Tab: () => {
        if (editor.isActive('table')) return false
        return at().listed ? change((s, tr) => shiftLevel(s, tr, o.look, 1)) : change((_, tr) => tr.insertText('\t'))
      },
      'Shift-Tab': () => !editor.isActive('table') && at().listed && change((s, tr) => shiftLevel(s, tr, o.look, -1)),
      // Tab writes a tab, so this is how to leave the text with the keyboard.
      Escape: () => { editor.commands.blur(); return true },
      'Shift-Enter': () => editor.commands.insertContent({ type: 'hardBreak' }),
      'Mod-Enter': () => editor.commands.insertContent({ type: 'hardBreak', attrs: { kind: 'page' } }),
      'Mod-Shift-8': () => change((s, tr) => toggleList(s, tr, o.look, 'bullet')),
      'Mod-Shift-7': () => change((s, tr) => toggleList(s, tr, o.look, 'number')),
      'Mod-Shift-9': () => change((s, tr) => toggleList(s, tr, o.look, 'clause')),
      'Mod-.': () => editor.commands.toggleMark('script', { at: 'super' }),
      'Mod-,': () => editor.commands.toggleMark('script', { at: 'sub' }),
      'Mod-Alt-0': style('normal'), 'Mod-Alt-1': style('heading 1'), 'Mod-Alt-2': style('heading 2'), 'Mod-Alt-3': style('heading 3'),
      'Mod-k': () => { o.link(); return true },
      'Mod-f': () => { o.find(); return true },
    }
  },
  addInputRules() {
    const { look } = this.options
    const rule = (find: RegExp, f: (state: EditorState, tr: Transaction, m: RegExpMatchArray) => unknown) => new InputRule({ find, handler: ({ state, range, match }) => {
      if (!isParagraph(state.selection.$from.parent) || listKind(look, state.selection.$from.parent.attrs)) return null
      state.tr.delete(range.from, range.to)
      f(state, state.tr, match)
    } })
    return [
      rule(/^[-*] $/, (s, tr) => toggleList(s, tr, look, 'bullet')),
      rule(/^1[.)] $/, (s, tr) => toggleList(s, tr, look, 'number')),
      rule(/^1\.1\.? $/, (s, tr) => { toggleList(s, tr, look, 'clause') }),
      rule(/^(#{1,3}) $/, (s, tr, m) => { const style = byRole(look, `heading ${m[1].length}`); if (style) setStyle(s, tr, look, style.id) }),
    ]
  },
  addProseMirrorPlugins() {
    const o = this.options
    const labelsKey = new PluginKey<DecorationSet>('labels'), placesKey = new PluginKey<DecorationSet>('places')
    const places = (doc: PMNode) => drawPlaces(doc, o.look, o.part === 'body', o.places)
    /** The menu of the app. Without anything it is about, the one of the browser stays, which corrects the spelling. */
    const menu = (view: EditorView, e: Event, at?: { x: number; y: number }) => {
      const s = view.state
      if (s.selection.empty && !imageAt(s) && !tableAt(s) && !linkAt(s)) return false
      e.preventDefault()
      const { left, bottom } = view.coordsAtPos(s.selection.from)
      o.menu(at ?? { x: left, y: bottom })
      return true
    }
    return [
      // What comes from others was already put right by the server.
      new Plugin({ appendTransaction: (trs, _, state) => (trs.some(t => t.docChanged && t.getMeta('rebased') === undefined) ? uniqueIds(state) : null) }),
      new Plugin<DecorationSet>({ key: labelsKey, state: { init: (_, s) => drawLabels(s.doc, o.look, o.start), apply: (tr, old) => (tr.docChanged ? drawLabels(tr.doc, o.look, o.start) : old) }, props: { decorations: s => labelsKey.getState(s) } }),
      new Plugin<DecorationSet>({ key: placesKey, state: { init: (_, s) => places(s.doc), apply: (tr, old) => (tr.docChanged ? places(tr.doc) : old) }, props: { decorations: s => placesKey.getState(s) } }),
      new Plugin<DecorationSet>({ key: marksKey, state: { init: () => DecorationSet.empty, apply: (tr, old) => { const c: Change[] | undefined = tr.getMeta(marksKey); return c ? drawChanges(tr.doc, c, o.part, o.gone) : old.map(tr.mapping, tr.doc) } }, props: { decorations: s => marksKey.getState(s) } }),
      new Plugin<DecorationSet>({ key: cursorsKey, state: { init: () => DecorationSet.empty, apply: (tr, old) => tr.getMeta(cursorsKey) ?? old.map(tr.mapping, tr.doc) }, props: { decorations: s => cursorsKey.getState(s) } }),
      new Plugin({
        key: findKey,
        state: { init: () => ({ query: '', at: -1, hits: [] as [number, number][] }), apply: (tr, old) => { const now = { ...old, ...tr.getMeta(findKey) }; return tr.docChanged || now.query !== old.query ? { ...now, hits: search(tr.doc, now.query) } : now } },
        props: { decorations: s => { const f = findKey.getState(s)!; return f.hits.length ? DecorationSet.create(s.doc, f.hits.map(([a, b], i) => Decoration.inline(a, b, { class: i === f.at ? 'hit on' : 'hit' }))) : null } },
      }),
      new Plugin({ props: {
        // The history of the page, which goes on where the one of the editor ends.
        handleKeyDown: (view, e) => {
          if (view.editable && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return menu(view, e)
          if (!(e.ctrlKey || e.metaKey) || e.altKey || !view.editable) return false
          const k = e.key.toLowerCase()
          if (k !== 'z' && k !== 'y') return false
          e.preventDefault()
          if (k === 'y' || e.shiftKey) o.redo(); else o.undo()
          return true
        },
        handlePaste: (_, e) => { const files = pictures(e.clipboardData); if (!files.length || e.clipboardData?.types.includes('text/html')) return false; o.images(files); return true },
        handleDrop: (view, e, _slice, moved) => { const files = pictures(e.dataTransfer); if (moved || !files.length) return false; o.images(files, view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos); return true },
        handleDOMEvents: {
          // The browser would move the cursor, and what is selected is what the menu is for.
          mousedown: (view, e) => { if (e.button !== 2 || !inSelection(view, e)) return false; e.preventDefault(); return true },
          contextmenu: (view, e) => {
            const mouse = e.button === 2
            // Shift asks for the menu of the browser. It also comes with Shift+F10, which is not the mouse.
            if (!view.editable || (mouse && e.shiftKey)) return false
            if (mouse) aim(view, e)
            return menu(view, e, mouse ? { x: e.clientX, y: e.clientY } : undefined)
          },
        },
        // Web pages put a paragraph inside each item of a list, and a paragraph here is the item.
        transformPastedHTML: html => {
          const d = new DOMParser().parseFromString(html, 'text/html')
          for (const p of d.querySelectorAll('li > p')) p.replaceWith(...p.childNodes)
          return d.body.innerHTML
        },
      } }),
    ]
  },
})

export const linkAt = (state: EditorState) => state.selection.$from.marks().find(m => m.type.name === 'link') ?? null
function inSelection(view: EditorView, e: MouseEvent): boolean {
  const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos
  const { ranges, empty } = view.state.selection
  return !empty && pos !== undefined && ranges.some(r => r.$from.pos <= pos && pos <= r.$to.pos)
}
/** Selects what is under the mouse, unless it is part of what is selected. */
function aim(view: EditorView, e: MouseEvent) {
  const dom = (e.target as HTMLElement).closest('.image')
  const { state } = view
  if (dom) state.doc.descendants((n, pos) => { if (n.type.name === 'image' && view.nodeDOM(pos) === dom) view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos))) })
  else if (!inSelection(view, e)) {
    const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos
    if (pos !== undefined) view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos))))
  }
}

/** An image with corners to pull. */
export function imageView(src: (media: string) => string) {
  return ({ node, view, getPos }: { node: PMNode; view: EditorView; getPos: () => number | undefined }) => {
    const dom = document.createElement('span')
    dom.className = 'image'
    const img = dom.appendChild(document.createElement('img'))
    const draw = (n: PMNode) => {
      node = n
      img.alt = n.attrs.alt ?? ''
      if (!img.src.endsWith(src(n.attrs.media))) img.src = src(n.attrs.media)
      if (n.attrs.width) img.style.cssText = `width:${n.attrs.width}px;aspect-ratio:${n.attrs.width}/${n.attrs.height || n.attrs.width}`
    }
    draw(node)
    img.onerror = () => dom.classList.add('broken')
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const grip = dom.appendChild(document.createElement('i'))
      grip.className = `pull ${corner}`
      const way = corner.endsWith('e') ? 1 : -1
      let from: { x: number; w: number; most: number } | null = null
      const size = (e: PointerEvent) => scaled(node, Math.min(from!.most, from!.w + (e.clientX - from!.x) * way))
      grip.onpointerdown = e => { if (!view.editable || e.button) return; e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId); from = { x: e.clientX, w: img.offsetWidth, most: Math.max(img.offsetWidth, (dom.parentElement ?? view.dom).clientWidth) } }
      grip.onpointermove = e => { if (from) img.style.width = `${size(e).width}px` }
      grip.onpointerup = e => {
        const pos = getPos()
        if (from && pos !== undefined && e.clientX !== from.x) { const { width, height } = size(e); view.dispatch(view.state.tr.setNodeAttribute(pos, 'width', width).setNodeAttribute(pos, 'height', height)) }
        from = null
      }
      grip.onpointercancel = () => { from = null; draw(node) }
    }
    return { dom, update: (n: PMNode) => { if (n.type.name !== 'image') return false; draw(n); return true }, stopEvent: (e: Event) => (e.target as HTMLElement).classList?.contains('pull'), ignoreMutation: () => true }
  }
}

/** What is selected, as the server wants it. Without words it is only where the cursor is. */
export function selected(state: EditorState): Selection {
  const { ranges, from, to, empty } = state.selection
  const blocks = new Set<string>()
  const text: string[] = []
  for (const r of ranges) {
    state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, pos) => { if (node.attrs.id && (node.type.name !== 'table' || (from <= pos && to >= pos + node.nodeSize))) blocks.add(node.attrs.id); return !isParagraph(node) })
    text.push(state.doc.textBetween(r.$from.pos, r.$to.pos, '\n', n => (n.type.name === 'hardBreak' ? '\n' : n.attrs.text ?? '')))
  }
  return { blocks: [...blocks], text: empty ? '' : text.join('\n') }
}

const CJK = '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}'
const WORD = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+(?:['’.,-](?![${CJK}])[\\p{L}\\p{N}\\p{M}]+)*`, 'gu')
export const countWords = (text: string) => text.match(WORD)?.length ?? 0

/** An address that can go into a link, or null. */
export function address(typed: string): string | null {
  const v = typed.trim()
  if (/^#./.test(v)) return v
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(v)) return `mailto:${v}`
  try {
    const url = new URL(/^[a-z][a-z+.-]*:/i.test(v) && !/^[^/]+:\d/.test(v) ? v : `https://${v}`)
    return url.protocol === 'mailto:' || (/^https?:$/.test(url.protocol) && /\.|^localhost$/.test(url.hostname)) ? (url.protocol === 'mailto:' ? v : url.href) : null
  } catch { return null }
}

/** Moves the selected image, and the page with it: a corner can be out of sight. */
export function putImage(editor: Editor, place: string) {
  editor.view.dispatch(setImage(editor.state, editor.state.tr, { place }))
  const image = imageAt(editor.state)
  if (image) (editor.view.nodeDOM(image.pos) as HTMLElement | null)?.scrollIntoView({ block: 'nearest' })
}
export const run = (editor: Editor, f: (state: EditorState, tr: Transaction) => unknown) => editor.chain().focus().command(({ state, tr }) => { f(state, tr); return true }).run()

import { type Editor, Extension, InputRule } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { byRole, labels, listLook, listOf, paraCss, runCss } from '../../shared/look.ts'
import { newId } from '../../shared/text.ts'
import type { Change, Look, Node, Selection } from '../../shared/types.ts'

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

export function listKind(look: Look, attrs: Record<string, any>): 'bullet' | 'number' | null {
  const at = listOf(look, attrs)
  const level = at && listLook(look, at.num)?.levels[at.level]
  return level ? (level.format === 'bullet' ? 'bullet' : 'number') : null
}
/** A style can put a paragraph in a list by itself, and `0` takes it out. */
const none = (look: Look, attrs: Record<string, any>) => ({ num: look.styles.find(s => s.id === (attrs.style ?? look.normal))?.num ? '0' : null, level: 0 })

export function toggleList(state: EditorState, tr: Transaction, look: Look, kind: 'bullet' | 'number') {
  const list = paragraphs(state)
  if (list.every(p => listKind(look, p.node.attrs) === kind)) { for (const { node, pos } of list) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...none(look, node.attrs) }); return tr }
  const before = list.length ? state.doc.resolve(list[0].pos).nodeBefore : null
  const goesOn = before && isParagraph(before) && listKind(look, before.attrs) === kind ? listOf(look, before.attrs)!.num : null
  const num = goesOn ?? (kind === 'bullet' ? 'bullet' : `number:${newId()}`)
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
/** The size and the colour of the text at the cursor, wherever they come from. */
export function dressAt(state: EditorState, look: Look): { size: number; color: string | null } {
  const { $from, empty, from } = state.selection
  const marks = state.storedMarks ?? (empty ? $from.marks() : state.doc.nodeAt(from)?.marks ?? $from.marks())
  const own = (name: string) => marks.find(m => m.type.name === name)?.attrs
  const run = runCss(own('run')?.xml ?? '', look.fonts)
  const style = look.styles.find(s => s.id === ($from.parent.attrs.style ?? look.normal))?.css ?? {}
  return { size: own('size')?.pt ?? run.size ?? style.size ?? look.base.size ?? 11, color: own('color')?.hex ?? run.color ?? style.color ?? look.base.color ?? null }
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
export function uniqueIds(state: EditorState): Transaction | null {
  const seen = new Map<string, { node: PMNode; pos: number }>()
  let tr: Transaction | null = null
  const set = (pos: number, attrs: object) => { tr ??= state.tr; tr.setNodeMarkup(pos, undefined, { ...tr.doc.nodeAt(pos)!.attrs, ...attrs }) }
  state.doc.descendants((node, pos) => {
    if ('id' in node.attrs) {
      const first = seen.get(node.attrs.id)
      if (!node.attrs.id) set(pos, { id: newId() })
      else if (!first) seen.set(node.attrs.id, { node, pos })
      else {
        if (first.node.attrs.sect && node.attrs.sect) set(first.pos, { sect: null })
        if (!first.node.content.size && node.content.size) { set(first.pos, { id: newId() }); seen.set(node.attrs.id, { node, pos }) } else set(pos, { id: newId() })
      }
    }
    return !isParagraph(node)
  })
  return tr
}

/* What is drawn over the text */

export const marksKey = new PluginKey<DecorationSet>('changes')
export const findKey = new PluginKey<{ query: string; at: number; hits: [number, number][] }>('find')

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
      rule(/^(#{1,3}) $/, (s, tr, m) => { const style = byRole(look, `heading ${m[1].length}`); if (style) setStyle(s, tr, look, style.id) }),
    ]
  },
  addProseMirrorPlugins() {
    const o = this.options
    const labelsKey = new PluginKey<DecorationSet>('labels')
    return [
      new Plugin({ appendTransaction: (trs, _, state) => (trs.some(t => t.docChanged) ? uniqueIds(state) : null) }),
      new Plugin<DecorationSet>({ key: labelsKey, state: { init: (_, s) => drawLabels(s.doc, o.look, o.start), apply: (tr, old) => (tr.docChanged ? drawLabels(tr.doc, o.look, o.start) : old) }, props: { decorations: s => labelsKey.getState(s) } }),
      new Plugin<DecorationSet>({ key: marksKey, state: { init: () => DecorationSet.empty, apply: (tr, old) => { const c: Change[] | undefined = tr.getMeta(marksKey); return c ? drawChanges(tr.doc, c, o.part, o.gone) : old.map(tr.mapping, tr.doc) } }, props: { decorations: s => marksKey.getState(s) } }),
      new Plugin({
        key: findKey,
        state: { init: () => ({ query: '', at: -1, hits: [] as [number, number][] }), apply: (tr, old) => { const now = { ...old, ...tr.getMeta(findKey) }; return tr.docChanged || now.query !== old.query ? { ...now, hits: search(tr.doc, now.query) } : now } },
        props: { decorations: s => { const f = findKey.getState(s)!; return f.hits.length ? DecorationSet.create(s.doc, f.hits.map(([a, b], i) => Decoration.inline(a, b, { class: i === f.at ? 'hit on' : 'hit' }))) : null } },
      }),
      new Plugin({ props: {
        // The history of the page, which goes on where the one of the editor ends.
        handleKeyDown: (view, e) => {
          if (!(e.ctrlKey || e.metaKey) || e.altKey || !view.editable) return false
          const k = e.key.toLowerCase()
          if (k !== 'z' && k !== 'y') return false
          e.preventDefault()
          if (k === 'y' || e.shiftKey) o.redo(); else o.undo()
          return true
        },
        handlePaste: (_, e) => { const files = pictures(e.clipboardData); if (!files.length || e.clipboardData?.types.includes('text/html')) return false; o.images(files); return true },
        handleDrop: (view, e, _slice, moved) => { const files = pictures(e.dataTransfer); if (moved || !files.length) return false; o.images(files, view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos); return true },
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

/** An image with a corner to pull. */
export function imageView(src: (media: string) => string) {
  return ({ node, view, getPos }: { node: PMNode; view: EditorView; getPos: () => number | undefined }) => {
    const dom = document.createElement('span')
    dom.className = 'image'
    const img = dom.appendChild(document.createElement('img'))
    const grip = dom.appendChild(document.createElement('i'))
    grip.className = 'pull'
    const draw = (n: PMNode) => {
      node = n
      img.alt = n.attrs.alt ?? ''
      if (!img.src.endsWith(src(n.attrs.media))) img.src = src(n.attrs.media)
      if (n.attrs.width) img.style.cssText = `width:${n.attrs.width}px;aspect-ratio:${n.attrs.width}/${n.attrs.height || n.attrs.width}`
    }
    draw(node)
    img.onerror = () => dom.classList.add('broken')
    let from: { x: number; w: number; h: number } | null = null
    const size = (e: PointerEvent) => { const w = Math.max(16, Math.round(from!.w + e.clientX - from!.x)); return { width: w, height: Math.max(1, Math.round(w * from!.h / from!.w)) } }
    grip.onpointerdown = e => { if (!view.editable) return; e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId); from = { x: e.clientX, w: img.offsetWidth, h: img.offsetHeight } }
    grip.onpointermove = e => { if (from) img.style.width = `${size(e).width}px` }
    grip.onpointerup = e => {
      const pos = getPos()
      if (from && pos !== undefined && e.clientX !== from.x) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...size(e) }))
      from = null
    }
    grip.onpointercancel = () => { from = null; draw(node) }
    return { dom, update: (n: PMNode) => { if (n.type.name !== 'image') return false; draw(n); return true }, stopEvent: (e: Event) => e.target === grip, ignoreMutation: () => true }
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

export const run = (editor: Editor, f: (state: EditorState, tr: Transaction) => unknown) => editor.chain().focus().command(({ state, tr }) => { f(state, tr); return true }).run()

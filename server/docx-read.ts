import type { Element } from '@xmldom/xmldom'
import { alignOf, BUILT_IN, fontName, HIGHLIGHTS, paraCss, runCss } from '../shared/look.ts'
import { schema } from '../shared/schema.ts'
import type { Css, ListLook, Look, Mark, Node, Part, Snapshot, StyleLook } from '../shared/types.ts'
import { elements, isW, kid, kids, Package, piece, prefixes, R, type Rel, val, W } from './docx-xml.ts'

const EMU = 9525
const MAX_DEPTH = 40
export const IMAGES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' }
export const extension = (path: string) => path.split('.').at(-1)!.toLowerCase()

/** Where each block of a part came from, so that what nobody edited goes back as it was. */
export interface Source { path: string; doc: Element; root: Element; known: Record<string, string>; from: Map<string, { element: Element; same: string }>
  /** The whole part, to tell whether anything in it changed. */
  same: string }

/** Properties the editor knows, by their name in the file, when they say nothing more than what it can hold. */
const plain = (e: Element, ...allowed: string[]) => [...e.attributes].every(a => allowed.includes(a.localName!) && a.namespaceURI === W)

const isOn = (e: Element | undefined) => !!e && /^(1|true|on)$/.test(val(e) ?? '1')

/** Text inside anything, for showing what cannot be edited. */
export function textOf(e: Element): string {
  if (isW(e, 't') || isW(e, 'delText')) return e.textContent ?? ''
  if (isW(e, 'tab')) return '\t'
  if (isW(e, 'br') || isW(e, 'cr')) return '\n'
  if (e.localName === 'Fallback') return ''
  // Mathematics has its own text element.
  if (e.localName === 't') return e.textContent ?? ''
  const parts = elements(e).map(textOf)
  return isW(e, 'p') ? `${parts.join('')}\n` : parts.join('')
}

class Reader {
  private counts: Record<string, number> = {}
  readonly from = new Map<string, { element: Element; same: string }>()
  // Written out, and not in the constructor: Node runs this file by itself inside the sandbox, and only removes the types.
  private letter: string
  private known: Record<string, string>
  private rels: Map<string, Rel>
  private has: (path: string) => boolean
  constructor(letter: string, known: Record<string, string>, rels: Map<string, Rel>, has: (path: string) => boolean) { this.letter = letter; this.known = known; this.rels = rels; this.has = has }

  private id(kind: string) { this.counts[kind] = (this.counts[kind] ?? 0) + 1; return `${this.letter}${kind}${this.counts[kind]}` }
  private raw(e: Element) { return piece(e, this.known) }
  private keep(node: Node, element: Element): Node { this.from.set(node.attrs!.id, { element, same: '' }); return node }

  blocks(parent: Element, depth = 0): Node[] {
    const out: Node[] = []
    for (const e of elements(parent)) {
      if (isW(e, 'sectPr') || isW(e, 'tcPr')) continue
      if (isW(e, 'p')) out.push(this.paragraph(e))
      else out.push((isW(e, 'tbl') && depth < MAX_DEPTH && this.table(e, depth)) || this.locked(e))
    }
    return out.length ? out : [{ type: 'paragraph', attrs: { id: this.id('p') } }]
  }

  private locked(e: Element): Node {
    const text = textOf(e).trim()
    const part = kid(kid(kid(e, 'sdtPr'), 'docPartObj'), 'docPartGallery')
    const kind = /^(bookmark|comment|permS|permE|move.*Range|proofErr)/.test(e.localName!) ? 'mark' : /table of contents/i.test(val(part) ?? '') ? 'contents' : 'other'
    return this.keep({ type: 'locked', attrs: { id: this.id('k'), xml: this.raw(e), text: text.length > 4000 ? `${text.slice(0, 4000)}…` : text, kind } }, e)
  }

  private paragraph(e: Element): Node {
    const attrs: Record<string, any> = { id: this.id('p') }
    const rest: string[] = []
    for (const p of elements(kid(e, 'pPr') ?? e)) {
      if (!kid(e, 'pPr')) break
      if (isW(p, 'pStyle')) attrs.style = val(p)
      else if (isW(p, 'jc') && plain(p, 'val') && ['left', 'center', 'right', 'both', 'start', 'end'].includes(val(p)!)) attrs.align = alignOf(val(p))
      else if (isW(p, 'numPr') && elements(p).every(x => isW(x, 'numId') || isW(x, 'ilvl'))) { attrs.num = val(kid(p, 'numId')) ?? null; attrs.level = Math.min(8, Math.max(0, Number(val(kid(p, 'ilvl')) ?? 0) || 0)) }
      else if (isW(p, 'sectPr')) attrs.sect = this.raw(p)
      else rest.push(this.raw(p))
    }
    if (rest.length) attrs.ppr = rest.join('')
    return this.keep({ type: 'paragraph', attrs, content: join(elements(e).flatMap(c => (isW(c, 'pPr') ? [] : this.inline(c, [])))) }, e)
  }

  private inline(e: Element, marks: Mark[]): Node[] {
    if (isW(e, 'r')) return this.run(e, marks)
    // Left by the spelling checker and by the last layout, and made again by Word.
    if (isW(e, 'proofErr')) return []
    if (isW(e, 'hyperlink')) {
      const rel = this.rels.get(e.getAttributeNS(R, 'id') ?? ''), anchor = val(e, 'anchor')
      const href = rel?.external ? rel.target + (anchor ? `#${anchor}` : '') : anchor ? `#${anchor}` : null
      if (href && !marks.some(m => m.type === 'link')) return elements(e).flatMap(c => this.inline(c, [...marks, { type: 'link', attrs: { href } }]))
    }
    if (isW(e, 'ins') && !marks.some(m => m.type === 'tracked')) {
      const by = Object.fromEntries([...e.attributes].filter(a => a.namespaceURI === W).map(a => [a.localName, a.value]))
      return elements(e).flatMap(c => this.inline(c, [...marks, { type: 'tracked', attrs: { by } }]))
    }
    const text = textOf(e)
    const kind = isW(e, 'del') || isW(e, 'moveFrom') ? 'deleted' : /math/.test(e.namespaceURI ?? '') ? 'math' : 'other'
    return [{ type: 'raw', attrs: { xml: this.raw(e), text, kind, wrap: 'paragraph' }, ...(marks.length && { marks }) }]
  }

  private run(e: Element, outer: Mark[]): Node[] {
    const marks = [...outer, ...this.marks(kid(e, 'rPr'))]
    const out: Node[] = []
    const add = (n: Node) => { out.push({ ...n, ...(marks.length && { marks }) }) }
    const write = (text: string) => { if (text) add({ type: 'text', text }) }
    for (const c of elements(e)) {
      if (isW(c, 'rPr') || isW(c, 'lastRenderedPageBreak')) continue
      // The file breaks lines of its own text anywhere. Only `w:br` is a line for the reader.
      if (isW(c, 't')) write((c.textContent ?? '').replace(/[\r\n]+/g, ' '))
      else if (isW(c, 'tab')) write('\t')
      else if (isW(c, 'noBreakHyphen')) write('\u2011')
      else if (isW(c, 'softHyphen')) write('\u00ad')
      else if (isW(c, 'cr') || (isW(c, 'br') && plain(c, 'type') && ['textWrapping', 'page', 'column'].includes(val(c, 'type') ?? 'textWrapping'))) add({ type: 'hardBreak', attrs: { kind: { page: 'page', column: 'column' }[val(c, 'type') ?? ''] ?? 'line' } })
      else add(this.image(c) ?? this.piece(c))
    }
    return out
  }

  private piece(e: Element): Node {
    const quiet = isW(e, 'fldChar') || isW(e, 'instrText') || isW(e, 'annotationRef') || isW(e, 'commentReference')
    const note = isW(e, 'footnoteReference') || isW(e, 'endnoteReference')
    const text = quiet ? '' : note ? `[${val(e, 'id')}]` : isW(e, 'sym') ? '•' : isW(e, 'pgNum') ? '#' : textOf(e).trim() || (/^(drawing|pict|object|AlternateContent)$/.test(e.localName!) ? '▣' : '')
    return { type: 'raw', attrs: { xml: this.raw(e), text, kind: note ? 'note' : quiet ? 'field' : 'other', wrap: 'run' } }
  }

  /** A drawing that is just a picture. */
  private image(e: Element): Node | null {
    if (!isW(e, 'drawing')) return null
    const all = (name: string) => [...e.getElementsByTagNameNS('*', name)]
    const [blip, ...others] = all('blip')
    if (!blip || others.length || !all('pic').length || all('txbxContent').length) return null
    const rel = this.rels.get(blip.getAttributeNS(R, 'embed') ?? '')
    if (!rel || rel.external || !IMAGES[extension(rel.target)] || !this.has(rel.target)) return null
    const size = all('extent')[0], about = all('docPr')[0]
    const side = (k: string) => Math.max(1, Math.round(Number(size?.getAttribute(k)) / EMU)) || null
    return { type: 'image', attrs: { media: rel.target, xml: this.raw(e), width: side('cx'), height: side('cy'), alt: about?.getAttribute('descr') ?? '' } }
  }

  private marks(rPr: Element | undefined): Mark[] {
    const out: Mark[] = [], rest: string[] = []
    const seen = new Set<string>()
    for (const p of rPr ? elements(rPr) : []) {
      const v = val(p), yes = v === undefined || /^(1|true|on)$/.test(v)
      const known = ((): Mark | null => {
        if (p.namespaceURI !== W || seen.has(p.localName!)) return null
        switch (p.localName) {
          case 'b': return yes ? { type: 'bold' } : null
          case 'i': return yes ? { type: 'italic' } : null
          case 'strike': return yes ? { type: 'strike' } : null
          case 'u': return v === 'single' && plain(p, 'val') ? { type: 'underline' } : null
          case 'color': return plain(p, 'val') && /^[0-9a-f]{6}$/i.test(v ?? '') ? { type: 'color', attrs: { hex: `#${v!.toLowerCase()}` } } : null
          case 'highlight': return HIGHLIGHTS[v ?? ''] ? { type: 'highlight', attrs: { name: v } } : null
          case 'sz': return Number(v) > 0 ? { type: 'size', attrs: { pt: Number(v) / 2 } } : null
          case 'vertAlign': return v === 'superscript' || v === 'subscript' ? { type: 'script', attrs: { at: v === 'superscript' ? 'super' : 'sub' } } : null
          case 'rFonts': { const f = val(p, 'ascii'); return f && plain(p, 'ascii', 'hAnsi', 'cs', 'eastAsia') && val(p, 'hAnsi') === f && fontName(f) === f && [val(p, 'cs'), val(p, 'eastAsia')].every(x => x === undefined || x === f) ? { type: 'font', attrs: { name: f } } : null }
        }
        return null
      })()
      if (known) { out.push(known); seen.add(p.localName!) }
      // The same property for scripts written from right to left. It follows the main one when that is all there is.
      else if (p.namespaceURI === W && (p.localName === 'szCs' && kid(rPr!, 'sz') && val(kid(rPr!, 'sz')) === v || (p.localName === 'bCs' && isOn(kid(rPr!, 'b')) || p.localName === 'iCs' && isOn(kid(rPr!, 'i'))) && yes)) continue
      else rest.push(this.raw(p))
    }
    return rest.length ? [{ type: 'run', attrs: { xml: rest.join('') } }, ...out] : out
  }

  /** Null when its cells do not make a plain grid. */
  private table(e: Element, depth: number): Node | null {
    if (elements(e).some(c => !isW(c, 'tblPr') && !isW(c, 'tblGrid') && !isW(c, 'tr'))) return null
    const widths = kids(kid(e, 'tblGrid') ?? e, 'gridCol').map(c => Math.round(Number(val(c, 'w')) / 15) || 0)
    const saved = { ...this.counts }
    const give = () => { this.counts = saved; return null }
    const id = this.id('t')
    const rows: Node[] = []
    /** The cell that each column still belongs to, while it goes down several rows. */
    let above: (Node | null)[] = []
    let width = 0
    for (const tr of kids(e, 'tr')) {
      if (elements(tr).some(c => !isW(c, 'trPr') && !isW(c, 'tc') && !isW(c, 'tblPrEx'))) return give()
      const trPr = kid(tr, 'trPr')
      if (kid(trPr, 'gridBefore') || kid(trPr, 'gridAfter') || kid(tr, 'tblPrEx')) return give()
      const cells: Node[] = []
      const now: (Node | null)[] = []
      let at = 0
      for (const tc of kids(tr, 'tc')) {
        const tcPr = kid(tc, 'tcPr')
        const span = Math.max(1, Number(val(kid(tcPr, 'gridSpan')) ?? 1) || 1)
        const merge = kid(tcPr, 'vMerge')
        if (kid(tcPr, 'hMerge')) return give()
        if (merge && val(merge) !== 'restart') {
          const owner = above[at]
          if (!owner || owner.attrs!.colspan !== span || (at && above[at - 1] === owner)) return give()
          owner.attrs!.rowspan++
          for (let i = 0; i < span; i++) now[at + i] = owner
        } else {
          const shd = kid(tcPr, 'shd')
          const fill = shd && plain(shd, 'val', 'color', 'fill') && val(shd) === 'clear' && /^[0-9a-f]{6}$/i.test(val(shd, 'fill') ?? '') ? `#${val(shd, 'fill')!.toLowerCase()}` : null
          const known = ['gridSpan', 'vMerge', ...(fill ? ['shd'] : [])]
          const sizes = Array.from({ length: span }, (_, i) => widths[at + i] ?? 0)
          const cell: Node = { type: 'tableCell', attrs: { colspan: span, rowspan: 1, colwidth: sizes.every(Boolean) ? sizes : null, wide: sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : null, fill, cpr: elements(tcPr ?? tc).filter(c => tcPr && !(c.namespaceURI === W && known.includes(c.localName!))).map(c => this.raw(c)).join('') }, content: this.blocks(tc, depth + 1) }
          cells.push(cell)
          for (let i = 0; i < span; i++) now[at + i] = merge ? cell : null
        }
        at += span
      }
      // A row made only of the ends of merged cells has nothing of its own to stand on.
      if (!cells.length || (width && at !== width)) return give()
      width = at
      above = now
      rows.push({ type: 'tableRow', attrs: { rpr: trPr ? elements(trPr).map(c => this.raw(c)).join('') : '' }, content: cells })
    }
    if (!rows.length) return give()
    const tblPr = kid(e, 'tblPr')
    const borders = kid(tblPr, 'tblBorders')
    const lines = borders ? elements(borders).some(b => !/^(none|nil)$/.test(val(b) ?? '')) : /grid|grade|tabela|table(?!.*(normal|plain))/i.test(val(kid(tblPr, 'tblStyle')) ?? '') || [...e.getElementsByTagNameNS(W, 'tcBorders')].length > 0
    return this.keep({ type: 'table', attrs: { id, tpr: tblPr ? elements(tblPr).map(c => this.raw(c)).join('') : '', plain: !lines }, content: rows }, e)
  }
}

/** Puts together pieces of text that look the same. Word cuts it at every edit. */
function join(list: Node[]): Node[] {
  const out: Node[] = []
  for (const n of list) {
    const last = out.at(-1)
    if (n.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(n.marks)) last.text += n.text!
    else out.push({ ...n })
  }
  return out
}

/** The same content always gives the same text. */
export const canon = (n: Node) => JSON.stringify(schema().nodeFromJSON(n).toJSON())

const LETTER: Record<Part, string> = { body: '', header: 'h', footer: 'f' }

export async function readPart(pkg: Package, part: Part, path: string): Promise<{ node: Node; source: Source }> {
  const doc = await pkg.xml(path)
  const top = doc.documentElement!
  if (top.namespaceURI !== W) throw new Error('This file uses the strict form of .docx, which cannot be opened yet. In Word, save it as a normal .docx and open that one.')
  const root = part === 'body' ? kid(top, 'body') : top
  if (!root) throw new Error('This file could not be read as .docx.')
  const known = prefixes(top)
  const reader = new Reader(LETTER[part], known, await pkg.rels(path), p => pkg.has(p))
  const node: Node = schema().nodeFromJSON({ type: 'doc', content: reader.blocks(root) }).toJSON()
  const visit = (n: Node) => { const f = n.attrs?.id && reader.from.get(n.attrs.id); if (f) f.same = canon(n); if (n.type !== 'paragraph') n.content?.forEach(visit) }
  visit(node)
  return { node, source: { path, doc: top, root, known, from: reader.from, same: canon(node) } }
}

const lastSection = (body: Element) => kids(body, 'sectPr').at(-1)

export interface Opened { snapshot: Snapshot; sources: Partial<Record<Part, Source>>; look: Look }

export async function readDocx(pkg: Package): Promise<Opened> {
  const main = await pkg.main()
  const body = await readPart(pkg, 'body', main)
  const section = lastSection(body.source.root)
  const rels = await pkg.rels(main)
  const sources: Opened['sources'] = { body: body.source }
  const snapshot: Snapshot = { body: body.node, header: null, footer: null }
  for (const part of ['header', 'footer'] as const) {
    const ref = section && kids(section, `${part}Reference`).find(e => val(e, 'type') === 'default')
    const path = rels.get(ref?.getAttributeNS(R, 'id') ?? '')?.target
    if (!path || !pkg.has(path)) continue
    const read = await readPart(pkg, part, path)
    snapshot[part] = read.node
    sources[part] = read.source
  }
  return { snapshot, sources, look: await readLook(pkg, section) }
}

async function readLook(pkg: Package, section: Element | undefined): Promise<Look> {
  const size = kid(section, 'pgSz'), margin = kid(section, 'pgMar')
  const pt = (e: Element | undefined, k: string, or: number) => { const n = Number(val(e, k)); return e && Number.isFinite(n) && val(e, k) ? Math.abs(n) / 20 : or }
  const page = { width: pt(size, 'w', 595.3), height: pt(size, 'h', 841.9), top: pt(margin, 'top', 72), right: pt(margin, 'right', 72), bottom: pt(margin, 'bottom', 72), left: pt(margin, 'left', 72) }

  const fonts: Record<string, string> = {}
  const theme = await pkg.part('theme')
  if (theme) {
    const root = (await pkg.xml(theme)).documentElement!
    for (const [tag, names] of [['majorFont', ['majorHAnsi', 'majorAscii']], ['minorFont', ['minorHAnsi', 'minorAscii']]] as const) {
      const latin = [...root.getElementsByTagNameNS('*', tag)][0]
      const face = latin && elements(latin).find(e => e.localName === 'latin')?.getAttribute('typeface')
      if (face && fontName(face)) for (const n of names) fonts[n] = fontName(face)!
    }
  }

  const styles: StyleLook[] = []
  let base: Css = { size: 10, font: 'Times New Roman' }
  let normal = 'Normal'
  const path = await pkg.part('styles')
  if (path) {
    const root = (await pkg.xml(path)).documentElement!
    const known = prefixes(root)
    const inner = (e: Element | undefined) => (e ? elements(e).map(x => piece(x, known)).join('') : '')
    const defaults = kid(root, 'docDefaults')
    base = { ...base, ...paraCss(inner(kid(kid(defaults, 'pPrDefault'), 'pPr'))), ...runCss(inner(kid(kid(defaults, 'rPrDefault'), 'rPr')), fonts) }
    const all = new Map(kids(root, 'style').map(e => [val(e, 'styleId') ?? '', e]))
    const made = new Map<string, StyleLook>()
    const make = (id: string, depth = 0): StyleLook | undefined => {
      const e = all.get(id), type = val(e, 'type') ?? 'paragraph'
      if (made.has(id)) return made.get(id)
      if (!e || depth > 20 || (type !== 'paragraph' && type !== 'character')) return undefined
      const parent = make(val(kid(e, 'basedOn')) ?? '', depth + 1)
      const pPr = kid(e, 'pPr'), numPr = kid(pPr, 'numPr'), outline = Number(val(kid(pPr, 'outlineLvl')) ?? NaN)
      const look: StyleLook = { id, name: val(kid(e, 'name')) ?? id, kind: type, css: { ...parent?.css, ...paraCss(inner(pPr)), ...runCss(inner(kid(e, 'rPr')), fonts) } }
      const level = outline >= 0 && outline < 9 ? outline + 1 : outline === 9 ? undefined : parent?.level
      if (level) look.level = level
      const num = val(kid(numPr, 'numId')) ?? parent?.num
      if (num && num !== '0') { look.num = num; look.numLevel = Number(val(kid(numPr, 'ilvl')) ?? parent?.numLevel ?? 0) || 0 }
      const next = val(kid(e, 'next'))
      if (next) look.next = next
      made.set(id, look)
      return look
    }
    for (const id of all.keys()) { const s = make(id); if (s) styles.push(s) }
    normal = kids(root, 'style').find(e => val(e, 'type') === 'paragraph' && /^(1|true|on)$/.test(val(e, 'default') ?? '')) ? val(kids(root, 'style').find(e => val(e, 'type') === 'paragraph' && /^(1|true|on)$/.test(val(e, 'default') ?? ''))!, 'styleId')! : styles.find(s => s.name.toLowerCase() === 'normal')?.id ?? 'Normal'
  }
  if (!styles.some(s => s.id === normal)) styles.unshift({ id: normal, name: 'Normal', kind: 'paragraph', css: {} })
  const plainLook = styles.find(s => s.id === normal)!
  for (const s of BUILT_IN) if (!styles.some(x => x.kind === 'paragraph' && x.name.toLowerCase() === s.name)) {
    const id = freeId(s.id, styles)
    const level = /outlineLvl w:val="(\d)"/.exec(s.xml)
    styles.push({ id, name: s.name, kind: 'paragraph', css: { ...plainLook.css, ...paraCss(s.xml), ...runCss(/<w:rPr>(.*)<\/w:rPr>/.exec(s.xml)![1]) }, ...(level && { level: Number(level[1]) + 1 }), next: normal })
  }

  const lists: Record<string, ListLook> = {}
  const numbering = await pkg.part('numbering')
  if (numbering) {
    const root = (await pkg.xml(numbering)).documentElement!
    const abstracts = new Map(kids(root, 'abstractNum').map(e => [val(e, 'abstractNumId'), e]))
    const readLevels = (e: Element | undefined) => {
      const out: ListLook['levels'] = []
      for (const l of e ? kids(e, 'lvl') : []) {
        const i = Number(val(l, 'ilvl')), css = paraCss(elements(kid(l, 'pPr') ?? l).filter(() => kid(l, 'pPr')).map(x => piece(x, prefixes(root))).join(''))
        const format = val(kid(l, 'numFmt')) ?? 'decimal', text = val(kid(l, 'lvlText')) ?? ''
        if (i >= 0 && i < 9) out[i] = { format, text: format === 'bullet' ? bullet(text) : text, start: Number(val(kid(l, 'start')) ?? 1) || 0, left: css.left ?? 0, hanging: css.first ? -css.first : 0 }
      }
      return Array.from(out, l => l ?? { format: 'none', text: '', start: 1, left: 0, hanging: 0 })
    }
    for (const num of kids(root, 'num')) {
      const abstract = val(kid(num, 'abstractNumId')) ?? ''
      const levels = readLevels(abstracts.get(abstract))
      let restart = false
      for (const o of kids(num, 'lvlOverride')) {
        const i = Number(val(o, 'ilvl')), start = val(kid(o, 'startOverride'))
        if (start !== undefined && levels[i]) { levels[i] = { ...levels[i], start: Number(start) || 0 }; restart = true }
      }
      lists[val(num, 'numId') ?? ''] = { key: `file ${abstract}`, levels, ...(restart && { restart }) }
    }
  }
  return { page, base, normal, styles, lists, fonts }
}

/** The id a style of the app gets in a document that has another style by that id. */
export const freeId = (id: string, styles: { id: string }[]) => { let out = id; for (let n = 2; styles.some(s => s.id === out); n++) out = `${id}Ink${n}`; return out }

/** Bullets are often letters of a font of symbols. */
const bullet = (t: string) => ({ '\uf0b7': '•', '\uf0a7': '▪', '\uf0d8': '➢', '\uf0fc': '✓', o: '◦', '·': '•', '§': '▪', 'Ø': '➢', 'ü': '✓' })[t] ?? (/[\ue000-\uf8ff]/.test(t) ? '•' : t)

import type { Document, Element } from '@xmldom/xmldom'
import { BUILT_IN, HYPERLINK, isClause, listLook, madeHere } from '../shared/look.ts'
import { grid } from '../shared/table.ts'
import { blocksOf, PARTS } from '../shared/text.ts'
import type { Look, Mark, Node, Part, Snapshot } from '../shared/types.ts'
import { placeOf, setPlace } from '../shared/image.ts'
import { canon, extension, freeId, IMAGES, type Opened, readDocx, type Source } from './docx-read.ts'
import { elements, escape, fromPieces, isW, kid, kids, Package, parseXml, piece, prefixes, R, toXml, val, W } from './docx-xml.ts'

const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
const EMU = 9525
/** Word refuses a file whose properties are out of this order. */
const RPR = 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(' ')
const PPR = 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(' ')
const TCPR = 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange'.split(' ')
const TBLPR = 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription tblPrChange'.split(' ')
const TWIPS = 15

type Piece = [name: string, xml: string]
const ordered = (list: Piece[], order: string[]) => {
  const at = (n: string) => { const i = order.indexOf(n); return i < 0 ? order.length : i }
  return [...new Map(list).entries()].sort((a, b) => at(a[0]) - at(b[0])).map(x => x[1]).join('')
}

class Writer {
  private pieces = new Map<string, Piece[]>()
  /** Lists made in the app, and the number each one gets in the file. */
  readonly lists: Map<string, string>
  readonly styles = new Set<string>()
  constructor(private pkg: Package, private path: string, private known: Record<string, string>, private source: Source | undefined, private look: Look, private media: (hash: string) => Buffer | undefined, shared: Map<string, string>, private nextList: () => string) { this.lists = shared }

  /** The elements of a piece kept from the file. One that is not well formed is left out: it can only come from outside. */
  private split(xml: string): Piece[] { return [...this.cut(xml)] }
  private cut(xml: string): Piece[] {
    if (!xml) return []
    let out = this.pieces.get(xml)
    if (!out) {
      try { out = fromPieces(xml, this.known).map(e => [e.namespaceURI === W ? e.localName! : e.nodeName, piece(e, this.known)]) } catch { out = [] }
      this.pieces.set(xml, out)
    }
    return out
  }
  private whole(xml: string) { return this.split(xml).map(p => p[1]).join('') }

  /** What to put in the file for a block: the original element when nobody changed it. */
  async block(n: Node): Promise<Element[] | string> {
    const was = this.source?.from.get(n.attrs!.id)
    if (was && was.same === canon(n)) return [was.element]
    if (n.type === 'paragraph') return this.paragraph(n)
    if (n.type === 'locked') return this.whole(n.attrs!.xml)
    return this.table(n)
  }
  /** The same, as text, for what goes inside a table. */
  private async text(n: Node): Promise<string> { const b = await this.block(n); return typeof b === 'string' ? b : b.map(e => piece(e, this.known)).join('') }

  private async paragraph(n: Node): Promise<string> {
    const { style, align, num, level, ppr, sect } = n.attrs!
    const props = this.split(ppr ?? '')
    if (style) { this.styles.add(style); props.push(['pStyle', `<w:pStyle w:val="${escape(style)}"/>`]) }
    if (align) props.push(['jc', `<w:jc w:val="${align === 'justify' ? 'both' : align}"/>`])
    if (num) {
      let id: string | undefined = num
      if (madeHere(num)) { id = this.lists.get(num); if (!id) this.lists.set(num, id = this.nextList()) }
      if (/^\d+$/.test(id!)) props.push(['numPr', `<w:numPr><w:ilvl w:val="${level ?? 0}"/><w:numId w:val="${id}"/></w:numPr>`])
    }
    if (sect) props.push(['sectPr', this.whole(sect)])
    const ppr2 = ordered(props, PPR)
    return `<w:p>${ppr2 && `<w:pPr>${ppr2}</w:pPr>`}${await this.inline(n.content ?? [])}</w:p>`
  }

  private async inline(list: Node[]): Promise<string> {
    let out = ''
    const mark = (n: Node, type: string) => n.marks?.find(m => m.type === type)
    // Links and tracked text wrap several runs.
    for (let i = 0; i < list.length;) {
      const outer = (n: Node) => JSON.stringify([mark(n, 'tracked')?.attrs, mark(n, 'link')?.attrs?.href])
      let end = i
      let runs = ''
      const href: string | undefined = mark(list[i], 'link')?.attrs?.href
      const blue = !!href && await this.isNew(href)
      while (end < list.length && outer(list[end]) === outer(list[i])) runs += await this.run(list[end++], blue)
      const by: Record<string, string> | undefined = mark(list[i], 'tracked')?.attrs?.by
      if (href?.startsWith('#')) runs = `<w:hyperlink w:anchor="${escape(href.slice(1))}" w:history="1">${runs}</w:hyperlink>`
      else if (href) runs = `<w:hyperlink r:id="${await this.pkg.link(this.path, 'hyperlink', href, true)}" w:history="1">${runs}</w:hyperlink>`
      if (by) runs = `<w:ins ${Object.entries(by).filter(([k]) => /^\w+$/.test(k)).map(([k, v]) => `w:${k}="${escape(String(v))}"`).join(' ')}>${runs}</w:ins>`
      out += runs
      i = end
    }
    return out
  }

  /** Whether a link was made in the app. It gets the looks of a link, and those of the file stay as they were. */
  private async isNew(href: string) {
    this.links ??= new Set([...(await this.pkg.rels(this.path)).values()].filter(r => r.type === 'hyperlink').map(r => r.target))
    return !href.startsWith('#') && !this.links.has(href)
  }
  private links?: Set<string>

  private props(marks: Mark[] = [], linked: boolean): string {
    const props: Piece[] = [...this.split(marks.find(m => m.type === 'run')?.attrs?.xml ?? '')]
    const put = (name: string, xml: string) => { props.push([name, xml]) }
    for (const { type, attrs } of marks) {
      if (type === 'bold') { put('b', '<w:b/>'); put('bCs', '<w:bCs/>') }
      if (type === 'italic') { put('i', '<w:i/>'); put('iCs', '<w:iCs/>') }
      if (type === 'underline') put('u', '<w:u w:val="single"/>')
      if (type === 'strike') put('strike', '<w:strike/>')
      if (type === 'color' && /^#[0-9a-f]{6}$/i.test(attrs!.hex)) put('color', `<w:color w:val="${attrs!.hex.slice(1).toUpperCase()}"/>`)
      if (type === 'highlight') put('highlight', `<w:highlight w:val="${escape(attrs!.name)}"/>`)
      if (type === 'size' && Number(attrs!.pt) > 0) { const half = Math.round(attrs!.pt * 2); put('sz', `<w:sz w:val="${half}"/>`); put('szCs', `<w:szCs w:val="${half}"/>`) }
      if (type === 'font') { const f = escape(attrs!.name); put('rFonts', `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}"/>`) }
      if (type === 'script') put('vertAlign', `<w:vertAlign w:val="${attrs!.at === 'super' ? 'superscript' : 'subscript'}"/>`)
    }
    if (linked && !props.some(p => p[0] === 'rStyle' || p[0] === 'color')) {
      const id = this.look.styles.find(s => s.kind === 'character' && s.name.toLowerCase() === 'hyperlink')?.id ?? 'Hyperlink'
      this.styles.add(id)
      put('rStyle', `<w:rStyle w:val="${escape(id)}"/>`)
    }
    const all = ordered(props, RPR)
    return all && `<w:rPr>${all}</w:rPr>`
  }

  private async run(n: Node, linked: boolean): Promise<string> {
    if (n.type === 'raw' && n.attrs!.wrap === 'paragraph') return this.whole(n.attrs!.xml)
    const inside = n.type === 'text' ? n.text!.split(/([\t\u2011\u00ad\n])/).map(t => ({ '\t': '<w:tab/>', '\u2011': '<w:noBreakHyphen/>', '\u00ad': '<w:softHyphen/>', '\n': '<w:br/>', '': '' })[t] ?? `<w:t xml:space="preserve">${escape(t)}</w:t>`).join('')
      : n.type === 'hardBreak' ? (n.attrs!.kind === 'line' ? '<w:br/>' : `<w:br w:type="${n.attrs!.kind === 'page' ? 'page' : 'column'}"/>`)
      : n.type === 'image' ? await this.image(n)
      : this.whole(n.attrs!.xml)
    return inside && `<w:r>${this.props(n.marks, linked)}${inside}</w:r>`
  }

  private async image(n: Node): Promise<string> {
    const { media, xml, width, height, alt } = n.attrs!
    const place = placeOf(n.attrs!)
    // The place the file gives is left as it was written there.
    const placed = (drawing: string) => (place && place !== placeOf({ xml: drawing }) ? setPlace(drawing, place) : drawing)
    let path: string = media
    if (!this.pkg.has(path)) {
      const data = /^[0-9a-f]{64}\.\w+$/.test(path) && this.media(path)
      if (!data) return ''
      path = `word/media/${path}`
      this.pkg.put(path, data)
      await this.pkg.declare(path, IMAGES[extension(path)] ?? 'image/png')
    }
    const id = await this.pkg.link(this.path, 'image', path)
    const cx = Math.round((width ?? 300) * EMU), cy = Math.round((height ?? 200) * EMU)
    const kept = xml && this.whole(xml)
    if (kept) {
      const was = (k: string) => Math.max(1, Math.round(Number(new RegExp(`<wp:extent [^>]*\\b${k}="(\\d+)"`).exec(kept)?.[1]) / EMU))
      // Pixels are rounder than the units of the file, so a size nobody changed is left alone.
      const resized = was('cx') !== width || was('cy') !== height
      const size = (k: string, v: number) => (s: string) => s.replace(new RegExp(` ${k}="\\d+"`), ` ${k}="${v}"`)
      return placed(kept).replace(/ r:embed="[^"]*"/, ` r:embed="${id}"`).replace(/<wp:extent [^>]*>|<a:ext (?=[^>]*c[xy]=)[^>]*>/g, (m: string) => resized ? size('cy', cy)(size('cx', cx)(m)) : m)
        // The description can be anywhere among the attributes, and twice would break the file.
        .replace(/<wp:docPr (?:[^>"]|"[^"]*")*>/, (tag: string) => (/ descr="/.test(tag) ? tag.replace(/ descr="[^"]*"/, () => ` descr="${escape(alt ?? '')}"`) : alt ? tag.replace('<wp:docPr', () => `<wp:docPr descr="${escape(alt)}"`) : tag))
    }
    const key = parseInt(id.replace(/\D/g, '') || '1', 10) + 9000
    return placed(`<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${key}" name="Image ${key}"${alt ? ` descr="${escape(alt)}"` : ''}/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${key}" name="Image ${key}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`)
  }

  private async table(n: Node): Promise<string> {
    const { tpr, plain } = n.attrs!
    const rows = n.content ?? []
    const columns = Math.max(...rows.map((_, r) => grid(rows, r).length))
    const widths: number[] = []
    rows.forEach((row, r) => { grid(rows, r).forEach(({ cell }, at, line) => { if (line[at - 1]?.cell !== cell) cell.attrs?.colwidth?.forEach((w: number, i: number) => { if (w) widths[at + i] ??= w }) }) })
    const room = this.look.page.width - this.look.page.left - this.look.page.right
    const known = widths.filter(Boolean)
    const rest = columns > known.length ? Math.max(40, (room * 4 / 3 - known.reduce((a, b) => a + b, 0)) / (columns - known.length)) : 0
    const w = (i: number) => Math.round((widths[i] || rest) * TWIPS)
    const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="7A7D98"/>`).join('')
    let out = `<w:tbl><w:tblPr>${ordered(this.split(tpr ?? ''), TBLPR) || (plain ? '' : `<w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders>`)}</w:tblPr><w:tblGrid>${Array.from({ length: columns }, (_, i) => `<w:gridCol w:w="${w(i)}"/>`).join('')}</w:tblGrid>`
    for (const [r, row] of rows.entries()) {
      const trPr = this.whole(row.attrs?.rpr ?? '')
      out += `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}`
      const line = grid(rows, r)
      for (let at = 0; at < line.length;) {
        const { cell, own } = line[at]
        const { colspan = 1, rowspan = 1, fill, cpr } = cell.attrs!
        const props = this.split(cpr ?? '')
        // The width in the file can differ from its columns. It stays while nobody drags them.
        const wide = cell.attrs!.colwidth?.reduce((a: number, b: number) => a + b, 0) ?? null
        if (wide !== cell.attrs!.wide || (wide === null && !props.some(p => p[0] === 'tcW'))) props.push(['tcW', `<w:tcW w:w="${Array.from({ length: colspan }, (_, i) => w(at + i)).reduce((a, b) => a + b, 0)}" w:type="dxa"/>`])
        if (colspan > 1) props.push(['gridSpan', `<w:gridSpan w:val="${colspan}"/>`])
        if (rowspan > 1) props.push(['vMerge', own ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>'])
        if (fill) props.push(['shd', `<w:shd w:val="clear" w:color="auto" w:fill="${fill.slice(1).toUpperCase()}"/>`])
        let inside = ''
        if (own) for (const b of cell.content ?? []) inside += await this.text(b)
        // A cell always ends with a paragraph.
        if (!own || cell.content?.at(-1)?.type !== 'paragraph') inside += '<w:p/>'
        out += `<w:tc><w:tcPr>${ordered(props, TCPR)}</w:tcPr>${inside}</w:tc>`
        at += colspan
      }
      out += '</w:tr>'
    }
    return `${out}</w:tbl>`
  }
}

/**
 * Fields, bookmarks and comments are marked at both ends, which can be in different paragraphs. When one end was
 * deleted the other goes too, or Word would refuse the file. A mark pasted twice stays only once.
 */
function repair(root: Element) {
  const drop = (e: Element) => { const run = e.parentNode as Element; run.removeChild(e); if (isW(run, 'r') && !elements(run).some(c => !isW(c, 'rPr'))) run.parentNode?.removeChild(run) }
  const all = [...root.getElementsByTagNameNS(W, '*')] as Element[]
  const open: { begin: Element; inside: Element[] }[] = []
  for (const e of all) {
    if (isW(e, 'fldChar')) {
      const type = val(e, 'fldCharType')
      if (type === 'begin') open.push({ begin: e, inside: [] })
      else if (!open.length) drop(e)
      else if (type === 'end') open.pop()
      else open.at(-1)!.inside.push(e)
    } else if (isW(e, 'instrText')) { if (open.length) open.at(-1)!.inside.push(e); else drop(e) }
  }
  for (const { begin, inside } of open) { drop(begin); inside.forEach(drop) }
  // The copy of a shape for old programs repeats ids of the document. It is whole by itself, and says nothing about the marks out here.
  const copied = (e: Element) => { for (let n = e.parentNode; n; n = n.parentNode) if ((n as Element).localName === 'Fallback') return true; return false }
  const marks = all.filter(e => /^(bookmark|commentRange)(Start|End)$/.test(e.localName!) && !copied(e))
  for (const kind of ['bookmark', 'commentRange']) {
    const starts = new Map<string, Element>(), ends = new Map<string, Element>()
    for (const [name, map] of [['Start', starts], ['End', ends]] as const) for (const e of marks) if (isW(e, kind + name)) { const id = val(e, 'id') ?? ''; if (map.has(id)) drop(e); else map.set(id, e) }
    for (const [a, b] of [[starts, ends], [ends, starts]]) for (const [id, e] of a) if (!b.has(id)) drop(e)
  }
}

const EMPTY = (tag: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${tag} xmlns:w="${W}" xmlns:r="${R}"/>`
/** Properties of a section start with its headers and footers. */
const setReference = (section: Element, part: Part, id: string) => {
  const e = section.ownerDocument!.createElementNS(W, `w:${part}Reference`)
  e.setAttributeNS(W, 'w:type', 'default'); e.setAttributeNS(R, 'r:id', id)
  section.insertBefore(e, section.firstChild)
}

/** Makes a .docx out of the file the document came from and what it says now. What did not change is not written again. */
export async function writeDocx(base: Buffer, snapshot: Snapshot, media: (hash: string) => Buffer | undefined): Promise<Buffer> {
  const pkg = await Package.open(base)
  const { sources, look }: Opened = await readDocx(pkg)
  const lists = new Map<string, string>(), styles = new Set<string>()
  let next = Math.max(0, ...Object.keys(look.lists).map(Number).filter(Number.isFinite))
  const nextList = () => String(++next)
  const main = sources.body!.path
  const docs = new Map<string, Document>()

  for (const part of PARTS) {
    const now = snapshot[part]
    let source = sources[part]
    if (!now) continue
    if (source && canon(now) === source.same) continue
    let path = source?.path
    let top: Element, root: Element
    if (source) { top = source.doc; root = source.root } else {
      if (!now.content?.some(n => n.type !== 'paragraph' || n.content?.length)) continue
      path = `word/ink-${part}.xml`
      const d = parseXml(EMPTY(part === 'header' ? 'hdr' : 'ftr'))
      top = root = d.documentElement!
      pkg.put(path, '')
      await pkg.declare(path, `${MIME}.${part}+xml`)
      const id = await pkg.link(main, part, path)
      const body = sources.body!.root
      let section = kids(body, 'sectPr').at(-1)
      if (!section) { section = body.ownerDocument!.createElementNS(W, 'w:sectPr'); body.appendChild(section) }
      setReference(section!, part, id)
      docs.set(main, body.ownerDocument!)
    }
    const known = source?.known ?? prefixes(top)
    const writer = new Writer(pkg, path!, known, source, look, media, lists, nextList)
    const out: Element[] = []
    for (const n of now.content ?? []) { const b = await writer.block(n); out.push(...(typeof b === 'string' ? fromPieces(b, known) : b)) }
    for (const s of writer.styles) styles.add(s)
    const doc = root.ownerDocument!
    // Kept from the part as it is now: the header of a new section may have just been added to it.
    const end = part === 'body' ? kids(root, 'sectPr').at(-1) : undefined
    while (root.firstChild) root.removeChild(root.firstChild)
    for (const e of out) root.appendChild(e.ownerDocument === doc ? e : doc.importNode(e, true))
    if (end) root.appendChild(end)
    else if (!elements(root).length) root.appendChild(doc.createElementNS(W, 'w:p'))
    repair(root)
    docs.set(path!, doc)
  }
  for (const [path, doc] of docs) pkg.put(path, declared(toXml(doc)))
  if (lists.size) await writeLists(pkg, main, look, lists)
  await writeStyles(pkg, main, look, styles)
  return pkg.save()
}
const declared = (xml: string) => (xml.startsWith('<?xml') ? xml : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`)

async function writeLists(pkg: Package, main: string, look: Look, lists: Map<string, string>) {
  let path = await pkg.part('numbering')
  if (!path) {
    path = 'word/numbering.xml'
    pkg.put(path, EMPTY('numbering'))
    await pkg.declare(path, `${MIME}.numbering+xml`)
    await pkg.link(main, 'numbering', path)
  }
  const doc = await pkg.xml(path), root = doc.documentElement!
  const known = prefixes(root)
  let id = Math.max(-1, ...kids(root, 'abstractNum').map(e => Number(val(e, 'abstractNumId')) || 0))
  const put = (xml: string, before?: Element | null) => { for (const e of fromPieces(xml, known)) root.insertBefore(doc.importNode(e, true), before ?? null) }
  for (const [num, number] of lists) {
    id++
    const list = listLook(look, num)!
    const levels = list.levels.map((l, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${l.format}"/><w:lvlText w:val="${escape(l.text)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${l.left * 20}" w:hanging="${l.hanging * 20}"/></w:pPr></w:lvl>`).join('')
    // Every definition goes before the first list that uses one.
    put(`<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="${isClause(list) ? 'multilevel' : 'hybridMultilevel'}"/>${levels}</w:abstractNum>`, kid(root, 'num') ?? kid(root, 'numIdMacAtCleanup'))
    put(`<w:num w:numId="${number}"><w:abstractNumId w:val="${id}"/></w:num>`, kid(root, 'numIdMacAtCleanup'))
  }
  pkg.put(path, declared(toXml(doc)))
}

/** Adds the styles of the app that the document uses and the file does not have. */
async function writeStyles(pkg: Package, main: string, look: Look, used: Set<string>) {
  let path = await pkg.part('styles')
  if (!used.size) return
  if (!path) {
    path = 'word/styles.xml'
    pkg.put(path, EMPTY('styles'))
    await pkg.declare(path, `${MIME}.styles+xml`)
    await pkg.link(main, 'styles', path)
  }
  const doc = await pkg.xml(path), root = doc.documentElement!
  const have = new Set(kids(root, 'style').map(e => val(e, 'styleId')))
  let added = ''
  for (const id of used) {
    if (have.has(id)) continue
    const s = look.styles.find(x => x.id === id), made = s ? BUILT_IN.find(b => b.name === s.name) : undefined
    if (made && s) added += made.xml.replace(`w:styleId="${made.id}"`, `w:styleId="${escape(id)}"`).replaceAll('NORMAL', escape(look.normal))
    else if (id === 'Hyperlink') added += HYPERLINK
  }
  if (!added) return
  for (const e of fromPieces(added, prefixes(root))) root.appendChild(doc.importNode(e, true))
  pkg.put(path, declared(toXml(doc)))
}

/** The images of a document that are not in the file it came from. */
export const ownMedia = (s: Snapshot): Set<string> => {
  const out = new Set<string>()
  const visit = (n: Node) => { if (n.type === 'image') out.add(n.attrs!.media); n.content?.forEach(visit) }
  for (const { node } of blocksOf(s)) if (node.type === 'paragraph') visit(node)
  return out
}

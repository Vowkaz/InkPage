import { DOMParser, type Document, type Element, XMLSerializer } from '@xmldom/xmldom'
import JSZip from 'jszip'
import { posix } from 'node:path'

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const MAX_UNPACKED = 400 * 1024 * 1024

export const NAMESPACES: Record<string, string> = {
  w: W, r: R,
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', a: 'http://schemas.openxmlformats.org/drawingml/2006/main', pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
}

export function parseXml(text: string): Document {
  // Entities are never used in these files, and could be made to grow without end.
  if (/<!DOCTYPE/i.test(text)) throw new Error('This file has a document type, which is not allowed.')
  return new DOMParser({ onError: (level, m) => { if (level !== 'warning') throw new Error(m) } }).parseFromString(text.replace(/^\ufeff/, ''), 'text/xml')
}
export const toXml = (n: Document | Element) => new XMLSerializer().serializeToString(n)
export const elements = (e: Element): Element[] => [...e.childNodes].filter((n): n is Element => n.nodeType === 1)
export const isW = (e: Element, name: string) => e.localName === name && e.namespaceURI === W
export const kids = (e: Element, name: string) => elements(e).filter(k => isW(k, name))
export const kid = (e: Element | null | undefined, name: string): Element | undefined => (e ? elements(e).find(k => isW(k, name)) : undefined)
export const val = (e: Element | null | undefined, name = 'val') => e?.getAttributeNS(W, name) ?? undefined
export const escape = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The prefixes a part declares at its top. */
export function prefixes(root: Element): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of [...root.attributes]) if (a.name.startsWith('xmlns:')) out[a.name.slice(6)] = a.value
  return out
}
/** An element as text, without the declarations that the part already has. What a piece declares by itself stays in it. */
export const piece = (e: Element, known: Record<string, string>) => toXml(e).replace(/ xmlns:([\w.-]+)="([^"]*)"/g, (all, p, uri) => (known[p] === uri ? '' : all))

/** Elements written as text, in the namespaces of the part they go to. */
export function fromPieces(xml: string, known: Record<string, string>): Element[] {
  const all = { ...NAMESPACES, ...known }
  return elements(parseXml(`<w:x ${Object.entries(all).map(([p, uri]) => `xmlns:${p}="${escape(uri)}"`).join(' ')}>${xml}</w:x>`).documentElement!)
}

export interface Rel { type: string; target: string; external: boolean }
const relsOf = (path: string) => { const at = path.lastIndexOf('/') + 1; return `${path.slice(0, at)}_rels/${path.slice(at)}.rels` }

/** The files inside a .docx, and the lists that tie them together. */
export class Package {
  private links = new Map<string, Document>()
  private types?: Document
  private zip: JSZip
  private constructor(zip: JSZip) { this.zip = zip }

  static async open(data: Buffer): Promise<Package> {
    if (data.subarray(0, 4).toString('hex') === 'd0cf11e0') throw new Error('This file is protected by a password or is an old .doc. Save it as a .docx without a password and open that one.')
    let zip
    try { zip = await JSZip.loadAsync(data) } catch { throw new Error('This file could not be read as .docx.') }
    const size = Object.values(zip.files).reduce((n, f) => n + ((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0)
    if (size > MAX_UNPACKED) throw new Error('This file is too large.')
    return new Package(zip)
  }

  has(path: string) { return !!this.zip.file(path) }
  async text(path: string) { const d = await this.data(path); if (!d) throw new Error('This file could not be read as .docx.'); return d.toString() }
  /** Counts what comes out, because the size written in the file can be a lie. */
  async data(path: string): Promise<Buffer | undefined> {
    const f = this.zip.file(path)
    if (!f) return undefined
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      const s = f.nodeStream()
      s.on('data', (d: Buffer) => { if ((size += d.length) > MAX_UNPACKED) { s.pause(); chunks.length = 0; reject(new Error('This file is too large.')) } else chunks.push(d) })
      s.on('error', reject)
      s.on('end', () => resolve(Buffer.concat(chunks)))
    })
  }
  async xml(path: string) { return parseXml(await this.text(path)) }
  put(path: string, content: string | Buffer) { this.zip.file(path, content) }

  private async relsDoc(path: string): Promise<Document> {
    let d = this.links.get(path)
    if (!d) this.links.set(path, d = this.has(relsOf(path)) ? await this.xml(relsOf(path)) : parseXml(`<Relationships xmlns="${PACKAGE_RELS}"/>`))
    return d
  }
  async rels(path: string): Promise<Map<string, Rel>> {
    return new Map(elements((await this.relsDoc(path)).documentElement!).map(e => {
      const external = e.getAttribute('TargetMode') === 'External', target = e.getAttribute('Target') ?? ''
      return [e.getAttribute('Id') ?? '', { external, type: (e.getAttribute('Type') ?? '').split('/').at(-1)!, target: external ? target : target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(path), target) }]
    }))
  }
  /** The id by which a part refers to another file or an address, new if it does not have one yet. */
  async link(path: string, type: string, target: string, external = false): Promise<string> {
    const rels = await this.rels(path)
    for (const [id, r] of rels) if (r.type === type && r.target === target && r.external === external) return id
    let n = 1
    while (rels.has(`ink${n}`)) n++
    const d = await this.relsDoc(path), e = d.createElementNS(PACKAGE_RELS, 'Relationship')
    e.setAttribute('Id', `ink${n}`); e.setAttribute('Type', `${R}/${type}`); e.setAttribute('Target', external ? target : `/${target}`)
    if (external) e.setAttribute('TargetMode', 'External')
    d.documentElement!.appendChild(e)
    this.put(relsOf(path), toXml(d))
    return `ink${n}`
  }
  /** Says what kind of file a new part is. */
  async declare(path: string, mime: string) {
    const d = this.types ??= await this.xml('[Content_Types].xml')
    if (elements(d.documentElement!).some(e => e.getAttribute('PartName') === `/${path}`)) return
    const e = d.createElementNS(TYPES, 'Override')
    e.setAttribute('PartName', `/${path}`); e.setAttribute('ContentType', mime)
    d.documentElement!.appendChild(e)
    this.put('[Content_Types].xml', toXml(d))
  }
  async main(): Promise<string> {
    const found = [...(await this.rels('')).values()].find(r => r.type === 'officeDocument')?.target
    if (!found || !this.has(found)) throw new Error('This file could not be read as .docx.')
    return found
  }
  /** A part that belongs to the main one, such as its styles. */
  async part(type: string): Promise<string | undefined> {
    const target = [...(await this.rels(await this.main())).values()].find(r => r.type === type && !r.external)?.target
    return target && this.has(target) ? target : undefined
  }
  async save(): Promise<Buffer> { return this.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) }
}

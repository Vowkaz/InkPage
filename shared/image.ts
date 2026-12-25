import type { Look, Node } from './types.ts'

/** Where an image goes, as in Word: in the line, at a side with the text around it, or in a corner of the page, inside its margins. */
export const PLACES = ['inline', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const
export type Place = typeof PLACES[number]
export const isCorner = (p: Place | null): boolean => !!p?.includes('-')

const part = (xml: string, side: 'H' | 'V') => new RegExp(`<wp:position${side}\\b[^>]*relativeFrom="(\\w+)"[^>]*>(.*?)</wp:position${side}>`, 's').exec(xml)
const aligned = (inner = '') => /<wp:align>\s*(\w+)\s*<\/wp:align>/.exec(inner)?.[1]

/** The place of an image. What nobody chose here is read from the file, and null is a place that has no name here. */
export function placeOf(attrs: Record<string, any>): Place | null {
  if ((PLACES as readonly string[]).includes(attrs.place)) return attrs.place
  const xml: string = attrs.xml ?? ''
  if (!/<wp:anchor\b/.test(xml)) return 'inline'
  const [h, v] = [part(xml, 'H'), part(xml, 'V')]
  const side = aligned(h?.[2])
  if (side !== 'left' && side !== 'right') return null
  if (/^(paragraph|line)$/.test(v?.[1] ?? '')) return /<wp:wrap(Square|Tight|Through)\b/.test(xml) ? side : null
  const end = aligned(v?.[2])
  return v?.[1] === 'margin' && (end === 'top' || end === 'bottom') ? `${end}-${side}` : null
}

const position = (side: 'H' | 'V', from: string, inner: string) => `<wp:position${side} relativeFrom="${from}">${inner}</wp:position${side}>`
/** The drawing of the file in another place. The picture, its size and its description stay as they are. */
export function setPlace(xml: string, place: Place): string {
  const [, , inner] = /<wp:(inline|anchor)\b[^>]*>(.*)<\/wp:\1>/s.exec(xml) ?? []
  if (inner === undefined) return xml
  const rest = inner.replace(/<wp:simplePos\b[^>]*\/>|<wp:position([HV])\b.*?<\/wp:position\1>|<wp:wrap(\w+)\b[^>]*(?:\/>|>.*?<\/wp:wrap\2>)|<wp14:sizeRel([HV])\b.*?<\/wp14:sizeRel\3>/gs, '')
  const put = (made: string) => xml.replace(/<wp:(inline|anchor)\b.*<\/wp:\1>/s, () => made)
  if (place === 'inline') return put(`<wp:inline distT="0" distB="0" distL="0" distR="0">${rest}</wp:inline>`)
  const side = place.endsWith('left') ? 'left' : 'right'
  const align = (v: string) => `<wp:align>${v}</wp:align>`
  const where = isCorner(place)
    ? position('H', 'margin', align(side)) + position('V', 'margin', align(place.split('-')[0]))
    : position('H', 'column', align(side)) + position('V', 'paragraph', '<wp:posOffset>0</wp:posOffset>')
  // The order of these is fixed: Word refuses the file when it is another.
  const [, size, after] = /^(.*?<wp:extent\b[^>]*?(?:\/>|><\/wp:extent>)(?:<wp:effectExtent\b[^>]*?(?:\/>|><\/wp:effectExtent>))?)(.*)$/s.exec(rest) ?? [null, '', rest]
  return put(`<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/>${where}${size}<wp:wrapSquare wrapText="bothSides"/>${after}</wp:anchor>`)
}

export interface Spot { id: string; index: number; place: Place; /** Drawn in the corner itself, and not beside its paragraph. */ there: boolean }

/** About how high a block is, in points. The screen has no pages, and this only tells whether something is on the first one. */
function height(n: Node, width: number): number {
  if (n.type === 'table') return (n.content ?? []).reduce((sum, r) => sum + Math.max(...r.content!.map(c => (c.content ?? []).reduce((s, b) => s + height(b, width / r.content!.length), 0))), 0)
  let letters = 0, pictures = 0
  for (const c of n.content ?? []) {
    if (c.type === 'hardBreak' && c.attrs?.kind === 'page') return Infinity
    if (c.type === 'image') { if (!isCorner(placeOf(c.attrs!))) pictures += (c.attrs!.height ?? 0) * .75 } else letters += (c.text ?? c.attrs?.text ?? '').length
  }
  return Math.max(1, Math.ceil(letters * 5.5 / Math.max(width, 20))) * 14 + 7 + pictures
}
/** Images out of the line, by the paragraph they are in. A corner is only drawn as one where it is sure to be the one of the first page. */
export function spots(body: Node, page: Look['page'], corners: boolean): Spot[] {
  const [width, room] = [page.width - page.left - page.right, page.height - page.top - page.bottom]
  const out: Spot[] = [], taken = new Set<Place>()
  let used = 0
  const visit = (n: Node, top: boolean) => {
    if (/<w:pageBreakBefore(?: w:val="(?:1|true|on)")?\s*\/>/.test(n.attrs?.ppr ?? '') && used) used = Infinity
    if (n.type === 'paragraph') n.content?.forEach((c, index) => {
      if (c.type !== 'image') return
      const place = placeOf(c.attrs!)
      if (!place || place === 'inline') return
      const there = corners && top && isCorner(place) && used < room && !taken.has(place)
      if (there) taken.add(place)
      out.push({ id: n.attrs!.id, index, place, there })
    })
    else n.content?.forEach(c => visit(c, top && n.type === 'doc'))
    if (top && n.type !== 'doc') { used += height(n, width); if (n.attrs?.sect) used = Infinity }
  }
  visit(body, true)
  // The end of the first page is the end of the sheet only when there is just one.
  return out.map(s => (s.place.startsWith('bottom') && used > room ? { ...s, there: false } : s))
}

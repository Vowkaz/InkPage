import { borderCss, find } from './look.ts'
import type { Node } from './types.ts'

export const BORDERS = ['all', 'outline', 'horizontal', 'none'] as const
export type Borders = typeof BORDERS[number]
const SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const
const DRAWN: Record<Borders, readonly string[]> = { all: SIDES, outline: ['top', 'left', 'bottom', 'right'], horizontal: ['top', 'bottom', 'insideH'], none: [] }
const OWN = /<w:tblBorders>.*?<\/w:tblBorders>|<w:tblBorders\/>/gs
export const LINE = '#7a7d98'

const sides = (tpr: string) => { const own = tpr.match(OWN)?.[0]; return own ? SIDES.map(s => [s, borderCss(find(own, s)) ?? 'none'] as const) : null }

/** The lines of a table for the screen, or nothing when the file does not say and the sheet draws its own. */
export function tableCss(tpr: string): string {
  const all = sides(tpr)
  return all?.some(([, v]) => v !== 'none') ? all.map(([s, v]) => `--b-${s}:${v === 'none' && s.startsWith('inside') ? '1px dotted var(--rule)' : v}`).join(';') : ''
}
/** Where the text of a cell stands in it. */
export const STANDS = ['top', 'center', 'bottom'] as const
export type Stand = typeof STANDS[number]
const STAND = /<w:vAlign\b[^>]*\/>/g
export const standOf = (cpr: string): Stand => STANDS.find(s => cpr.match(STAND)?.[0].includes(`"${s}"`)) ?? 'top'
export const setStand = (cpr: string, to: Stand): string => cpr.replace(STAND, '') + (to === 'top' ? '' : `<w:vAlign w:val="${to}"/>`)

/** The lines a cell has of its own, which win over those of the table, and where its text stands. */
export function cellCss(cpr: string): string {
  const stand = standOf(cpr), at = stand === 'top' ? [] : [`vertical-align:${stand === 'center' ? 'middle' : stand}`]
  const own = /<w:tcBorders>.*?<\/w:tcBorders>/s.exec(cpr)?.[0]
  return [...at, ...(own ? cellLines(own) : [])].join(';')
}
function cellLines(own: string): string[] {
  return (['top', 'left', 'bottom', 'right'] as const).flatMap(s => { const v = borderCss(find(own, s)); return v ? [`border-${s}:${v === 'none' ? 'hidden' : v}`] : [] })
}
/** Which lines a table has, for the toolbar. Null is a mix that has no name here. */
export function bordersOf(tpr: string, plain: boolean): Borders | null {
  const all = sides(tpr)
  if (!all) return plain ? 'none' : 'all'
  const drawn = all.filter(([, v]) => v !== 'none').map(([s]) => s)
  return BORDERS.find(k => DRAWN[k].length === drawn.length && DRAWN[k].every(s => (drawn as string[]).includes(s))) ?? null
}
export const lineColor = (tpr: string): string => { const c = / w:color="([0-9a-f]{6})"/i.exec(tpr.match(OWN)?.[0] ?? '')?.[1]; return c ? `#${c.toLowerCase()}` : LINE }
export function setBorders(tpr: string, kind: Borders, color = lineColor(tpr)): string {
  const lines = SIDES.map(s => (DRAWN[kind].includes(s) ? `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="${color.slice(1).toUpperCase()}"/>` : `<w:${s} w:val="nil"/>`)).join('')
  const rest = tpr.replace(OWN, '')
  return `${/<w:tblW /.test(rest) ? '' : '<w:tblW w:w="0" w:type="auto"/>'}${rest}<w:tblBorders>${lines}</w:tblBorders>`
}
export const dropCellBorders = (cpr: string) => cpr.replace(/<w:tcBorders>.*?<\/w:tcBorders>|<w:tcBorders\/>/gs, '')

/** The cell on each column of a row, counting those that come down from the rows above. */
export function grid(rows: Node[], row: number): { cell: Node; own: boolean }[] {
  const lines: { cell: Node; own: boolean }[][] = rows.slice(0, row + 1).map(() => [])
  for (let r = 0; r <= row; r++) {
    let at = 0
    for (const cell of rows[r].content ?? []) {
      while (lines[r][at]) at++
      const { colspan = 1, rowspan = 1 } = cell.attrs ?? {}
      for (let i = 0; i < rowspan && r + i <= row; i++) for (let c = 0; c < colspan; c++) lines[r + i][at + c] = { cell, own: i === 0 }
      at += colspan
    }
  }
  return Array.from(lines[row], x => x ?? { cell: { type: 'tableCell', attrs: {}, content: [] }, own: true })
}

/** Gives every column the same width, in place. The table stays as wide as it is. */
export function evenColumns(t: Node) {
  const rows = t.content!
  const lines = rows.map((_, r) => grid(rows, r))
  const columns = Math.max(...lines.map(l => l.length))
  const widths: number[] = []
  for (const line of lines) line.forEach(({ cell }, at) => { if (line[at - 1]?.cell !== cell) cell.attrs?.colwidth?.forEach((w: number, i: number) => { if (w) widths[at + i] ??= w }) })
  const known = widths.filter(Boolean)
  const each = known.length === columns ? Math.round(known.reduce((a, b) => a + b, 0) / columns) : 0
  for (const row of rows) for (const cell of row.content!) cell.attrs = { ...cell.attrs, colwidth: each ? Array(cell.attrs?.colspan ?? 1).fill(each) : null }
}

const blank = (n: Node) => !n.content?.some(p => p.type !== 'paragraph' || p.content?.length)

/** Joins the cells of a rectangle into its first one, in place. Rows and columns are counted on the grid, and the ends are not included. */
export function mergeCells(t: Node, top: number, left: number, bottom: number, right: number) {
  const rows = t.content!
  const lines = rows.slice(top, bottom).map((_, i) => grid(rows, top + i).slice(left, right))
  const places = new Map<Node, number>()
  for (const l of lines) for (const { cell } of l) places.set(cell, (places.get(cell) ?? 0) + 1)
  if (top < 0 || left < 0 || lines.length !== bottom - top || lines.some(l => l.length !== right - left) || places.size < 2) throw new Error('Those cells cannot be merged: choose a rectangle of two or more cells of the table.')
  for (const [cell, n] of places) if (n !== (cell.attrs?.colspan ?? 1) * (cell.attrs?.rowspan ?? 1)) throw new Error('Those cells cannot be merged: part of a merged cell is outside them.')
  const [first, ...others] = places.keys()
  const wide = lines[0].flatMap(({ cell }, i, l) => (l[i - 1]?.cell === cell ? [] : cell.attrs?.colwidth ?? [0]))
  const content = [first, ...others].filter(c => !blank(c)).flatMap(c => c.content!)
  if (content.length) first.content = content
  first.attrs = { ...first.attrs, colspan: right - left, rowspan: bottom - top, colwidth: wide.length === right - left && wide.every(Boolean) ? wide : null }
  for (const r of rows) r.content = r.content!.filter(c => !others.includes(c))
  // A row needs a cell of its own. One left without any is no longer a row.
  for (let r = rows.length - 1; r >= 0; r--) if (!rows[r].content!.length) {
    for (const cell of new Set(grid(rows, r).map(x => x.cell))) cell.attrs!.rowspan--
    rows.splice(r, 1)
  }
}

/** Gives back the cells that a merged one took the place of. The text stays in the first. */
export function splitCell(t: Node, row: number, column: number, newId: () => string) {
  const rows = t.content!
  const lines = rows.map((_, r) => grid(rows, r))
  const cell = lines[row]?.[column]?.cell
  const { colspan = 1, rowspan = 1, colwidth } = cell?.attrs ?? {}
  if (!cell || colspan * rowspan === 1) throw new Error('That is not a merged cell.')
  const top = lines.findIndex(l => l.some(x => x.cell === cell)), left = lines[top].findIndex(x => x.cell === cell)
  const like = cell.content?.find(n => n.type === 'paragraph')?.attrs
  const attrs = (c: number) => ({ ...cell.attrs, colspan: 1, rowspan: 1, colwidth: colwidth ? [colwidth[c]] : null })
  for (let r = 0; r < rowspan; r++) {
    const own = lines[top + r].filter((x, i, l) => i < left && x.own && l[i - 1]?.cell !== x.cell).length
    const made = Array.from({ length: colspan }, (_, c): Node => ({ type: 'tableCell', attrs: attrs(c), content: [{ type: 'paragraph', attrs: { ...like, sect: null, id: newId() } }] }))
    if (!r) made[0].content = cell.content
    rows[top + r].content!.splice(own, r ? 0 : 1, ...made)
  }
}

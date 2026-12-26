import type { Node as PMNode } from '@tiptap/pm/model'
import { fontName, HIGHLIGHTS } from '../shared/look.ts'
import { PLACES } from '../shared/image.ts'

type Rule = (v: any) => boolean
const text: Rule = v => typeof v === 'string', none: Rule = v => v === null || text(v)
const between = (min: number, max: number, whole = false): Rule => v => typeof v === 'number' && v >= min && v <= max && (!whole || Number.isInteger(v))
const oneOf = (...all: readonly (string | null)[]): Rule => v => all.includes(v)
const color: Rule = v => text(v) && /^#[0-9a-f]{6}$/i.test(v)
const orNull = (r: Rule): Rule => v => v === null || r(v)

/** What each value of a document can be. The rest is text or nothing. */
const RULES: Record<string, Rule> = {
  'paragraph.level': between(0, 8, true), 'paragraph.align': oneOf(null, 'left', 'center', 'right', 'justify'),
  'raw.wrap': oneOf('run', 'paragraph'), 'hardBreak.kind': oneOf('line', 'page', 'column'),
  'image.place': oneOf(null, ...PLACES), 'image.width': orNull(between(0, 1e5)), 'image.height': orNull(between(0, 1e5)),
  'table.plain': v => typeof v === 'boolean',
  // A merged cell takes memory for each place it says it covers.
  'tableCell.colspan': between(1, 1000, true), 'tableCell.rowspan': between(1, 10_000, true),
  'tableCell.colwidth': orNull(v => Array.isArray(v) && v.length <= 1000 && v.every(orNull(between(0, 1e5)))), 'tableCell.wide': orNull(between(0, 1e6)), 'tableCell.fill': orNull(color),
  'color.hex': color, 'highlight.name': v => text(v) && Object.hasOwn(HIGHLIGHTS, v), 'size.pt': between(.5, 10_000), 'script.at': oneOf('super', 'sub'),
  'font.name': v => text(v) && fontName(v) === v,
  'tracked.by': orNull(v => typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(text)),
}
const NEVER_NULL = new Set(['ppr', 'xml', 'tpr', 'rpr', 'cpr', 'text', 'kind', 'alt'])

/** Throws when something new has a value the app would not know how to draw or save. Some go into styles, so they could also draw over the page. */
export function checkValues(next: PMNode, old: PMNode) {
  const known = new Set<PMNode>()
  old.descendants(n => { known.add(n) })
  const check = (type: string, attrs: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(attrs)) if (!(RULES[`${type}.${k}`] ?? (NEVER_NULL.has(k) ? text : none))(v)) throw new Error(`${type}.${k} cannot be that.`)
  }
  // Steps share what they did not touch, so only what changed is looked at.
  next.descendants(n => {
    if (known.has(n)) return false
    check(n.type.name, n.attrs)
    for (const m of n.marks) check(m.type.name, m.attrs)
  })
}

/** Space and indents of a paragraph. `line` is a multiple of the text, the rest is in points, and null takes one away. */
export interface Space { line?: number | null; before?: number | null; after?: number | null; left?: number | null; right?: number | null; first?: number | null }

/** The mark at the end of a paragraph and an old version of it have properties with the same names. */
const INNER = /<w:rPr>.*?<\/w:rPr>|<w:pPrChange.*?<\/w:pPrChange>/gs

/** Changes the attributes of one property, and leaves alone those it was not told about. */
function edit(xml: string, tag: string, change: Record<string, string | null>): string {
  if (!Object.keys(change).length) return xml
  const kept: string[] = []
  const own = xml.replace(INNER, m => { kept.push(m); return '' })
  const pattern = new RegExp(`<w:${tag}(?=[ />])[^>]*/>`, 'g')
  const attrs = new Map([...(own.match(pattern)?.[0] ?? '').matchAll(/ ([\w:]+)="([^"]*)"/g)].map(m => [m[1], m[2]]))
  for (const [k, v] of Object.entries(change)) if (v === null) attrs.delete(`w:${k}`); else attrs.set(`w:${k}`, v)
  const made = attrs.size ? `<w:${tag}${[...attrs].map(([k, v]) => ` ${k}="${v}"`).join('')}/>` : ''
  return own.replace(pattern, '') + made + kept.join('')
}

/** The properties of a paragraph with another space or indent. What each one replaces, such as automatic space, goes away. */
export function setSpace(ppr: string, s: Space): string {
  const twips = (v: number | null) => (v === null ? null : String(Math.round(v * 20)))
  const spacing: Record<string, string | null> = {}, ind: Record<string, string | null> = {}
  if (s.line !== undefined) Object.assign(spacing, { line: s.line === null ? null : String(Math.round(s.line * 240)), lineRule: s.line === null ? null : 'auto' })
  for (const k of ['before', 'after'] as const) if (s[k] !== undefined) Object.assign(spacing, { [k]: twips(s[k]), [`${k}Autospacing`]: null, [`${k}Lines`]: null })
  for (const [k, old] of [['left', 'start'], ['right', 'end']] as const) if (s[k] !== undefined) Object.assign(ind, { [k]: twips(s[k]), [old]: null, [`${k}Chars`]: null, [`${old}Chars`]: null })
  if (s.first !== undefined) Object.assign(ind, { firstLine: s.first !== null && s.first >= 0 ? twips(s.first) : null, hanging: s.first !== null && s.first < 0 ? twips(-s.first) : null, firstLineChars: null, hangingChars: null })
  return edit(edit(ppr, 'spacing', spacing), 'ind', ind)
}

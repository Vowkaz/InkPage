import type { Css, ListLevel, ListLook, Look, Node, StyleLook } from './types.ts'
import { darkFill, darkMark, darkText } from './shade.ts'

/*
 * What Word's properties look like on the screen. They are read from the XML kept with each piece of text, which this
 * app wrote itself with one serializer, so plain patterns are enough.
 */
const attr = (tag: string, name: string) => new RegExp(` w:${name}="([^"]*)"`).exec(tag)?.[1]
export const find = (xml: string, name: string) => new RegExp(`<w:${name}(?=[ />])[^>]*>`).exec(xml)?.[0]
const points = (v: string | undefined) => (v !== undefined && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) / 20 : undefined)
const on = (tag: string | undefined) => (tag === undefined ? undefined : !/^(0|false|off|none)$/.test(attr(tag, 'val') ?? '1'))
const hex = (v: string | undefined) => (v && /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined)
/** A font name goes into a style, so it keeps to letters, digits and a little more. */
export const fontName = (v: string | undefined) => v?.replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || undefined

/** A line of a border, as Word describes it. Without a colour it takes the one of the text. */
export function borderCss(tag: string | undefined): string | undefined {
  if (!tag) return undefined
  const v = attr(tag, 'val') ?? 'single', color = hex(attr(tag, 'color'))
  if (v === 'nil' || v === 'none') return 'none'
  const style = /double|triple|thick.*thin|thin.*thick/i.test(v) ? 'double' : /^dotted$/.test(v) ? 'dotted' : /dash|dot/i.test(v) ? 'dashed' : 'solid'
  return `${Math.max(style === 'double' ? 2.25 : .75, (Number(attr(tag, 'sz')) || 4) / 8)}pt ${style} ${color ? `light-dark(${color},${darkMark(color)})` : 'currentColor'}`
}

export const HIGHLIGHTS: Record<string, string> = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff' }

const clean = <T extends object>(o: T): T => { for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]; return o }

export function runCss(xml: string, fonts: Record<string, string> = {}): Css {
  if (!xml) return {}
  const font = find(xml, 'rFonts'), size = find(xml, 'sz'), color = find(xml, 'color'), u = find(xml, 'u'), align = find(xml, 'vertAlign'), mark = find(xml, 'highlight'), shd = find(xml, 'shd')
  const v = align && attr(align, 'val')
  return clean({
    font: font && fontName(attr(font, 'ascii') ?? attr(font, 'hAnsi') ?? fonts[attr(font, 'asciiTheme') ?? attr(font, 'hAnsiTheme') ?? '']),
    size: size && Number(attr(size, 'val')) / 2 || undefined,
    bold: on(find(xml, 'b')), italic: on(find(xml, 'i')), underline: on(u), strike: on(find(xml, 'strike')) ?? on(find(xml, 'dstrike')),
    caps: on(find(xml, 'caps')), smallCaps: on(find(xml, 'smallCaps')), hidden: on(find(xml, 'vanish')),
    color: color && hex(attr(color, 'val')),
    fill: (mark && HIGHLIGHTS[attr(mark, 'val') ?? '']) || (shd && hex(attr(shd, 'fill'))) || undefined,
    script: v === 'superscript' ? 'super' as const : v === 'subscript' ? 'sub' as const : undefined,
  })
}

const ALIGN: Record<string, Css['align']> = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }
export const alignOf = (v: string | undefined) => ALIGN[v ?? '']

export function paraCss(xml: string): Css {
  if (!xml) return {}
  // The mark at the end of a paragraph has properties of its own, with some of the same names.
  xml = xml.replace(/<w:rPr>.*?<\/w:rPr>|<w:pPrChange.*?<\/w:pPrChange>/gs, '')
  const s = find(xml, 'spacing') ?? '', i = find(xml, 'ind') ?? '', jc = find(xml, 'jc'), shd = find(xml, 'shd')
  const line = Number(attr(s, 'line')) || undefined, exact = /^(exact|atLeast)$/.test(attr(s, 'lineRule') ?? '')
  const auto = (name: string) => /^(1|true|on)$/.test(attr(s, name) ?? '')
  const hanging = points(attr(i, 'hanging'))
  const box = /<w:pBdr>.*?<\/w:pBdr>/s.exec(xml)?.[0] ?? ''
  const rule = (side: string) => { const b = borderCss(find(box, side)); return b === 'none' ? undefined : b }
  return clean({
    align: jc ? alignOf(attr(jc, 'val')) : undefined,
    before: auto('beforeAutospacing') ? 14 : points(attr(s, 'before')), after: auto('afterAutospacing') ? 14 : points(attr(s, 'after')),
    line: line && !exact ? line / 240 : undefined, lineExact: line && exact ? line / 20 : undefined,
    left: points(attr(i, 'left') ?? attr(i, 'start')), right: points(attr(i, 'right') ?? attr(i, 'end')),
    first: hanging !== undefined ? -hanging : points(attr(i, 'firstLine')),
    fill: shd && hex(attr(shd, 'fill')), pageBreak: on(find(xml, 'pageBreakBefore')), ruleTop: rule('top'), ruleBottom: rule('bottom'),
  })
}

/** The declarations of a style. On the dark sheet colours are redrawn, and only there: `--dark-*` hold them. */
export function cssText(c: Css): string {
  const out: string[] = []
  const put = (k: string, v: string | number | undefined | false) => { if (v !== undefined && v !== false) out.push(`${k}:${v}`) }
  put('font-family', c.font && `"${c.font}",${STAND_INS[c.font] ?? 'var(--font-sans)'}`)
  put('font-size', c.size && `${c.size}pt`)
  put('font-weight', c.bold === undefined ? undefined : c.bold ? 700 : 400)
  put('font-style', c.italic === undefined ? undefined : c.italic ? 'italic' : 'normal')
  if (c.underline !== undefined || c.strike !== undefined) put('text-decoration-line', [c.underline && 'underline', c.strike && 'line-through'].filter(Boolean).join(' ') || 'none')
  put('text-transform', c.caps && 'uppercase')
  put('font-variant-caps', c.smallCaps && 'small-caps')
  if (c.script) { put('vertical-align', c.script); put('font-size', '.65em') }
  put('opacity', c.hidden && '.45')
  if (c.color) { put('color', c.color); put('--dark-color', darkText(c.color)) }
  if (c.fill) { put('background-color', c.fill); put('--dark-fill', darkFill(c.fill)) }
  put('text-align', c.align)
  put('margin-top', c.before !== undefined && `${c.before}pt`); put('margin-bottom', c.after !== undefined && `${c.after}pt`)
  put('margin-left', c.left !== undefined && `${c.left}pt`); put('margin-right', c.right !== undefined && `${c.right}pt`)
  put('text-indent', c.first !== undefined && `${c.first}pt`)
  put('border-top', c.ruleTop); put('border-bottom', c.ruleBottom)
  // Word measures a line by the font, which is taller than its size.
  put('line-height', c.lineExact ? `${c.lineExact}pt` : c.line && Math.round(c.line * 122) / 100)
  return out.join(';')
}
/** Fonts that take the same room, for computers without Microsoft's. */
const STAND_INS: Record<string, string> = { Calibri: 'Carlito,sans-serif', Cambria: 'Caladea,serif', 'Times New Roman': '"Liberation Serif",Tinos,serif', Arial: '"Liberation Sans",Arimo,sans-serif', 'Courier New': '"Liberation Mono",monospace', Georgia: 'serif', Garamond: 'serif', 'Book Antiqua': 'serif', Archivo: '"Archivo Variable",Arial,sans-serif' }

/* Styles that every document has at hand, by the name Word knows them by. Written to the file only when used. */
const W = (id: string, name: string, next: string, ppr: string, rpr: string) => ({ id, name, xml: `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="NORMAL"/>${next && `<w:next w:val="${next}"/>`}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>` })
export const BUILT_IN = [
  W('Title', 'title', 'NORMAL', '<w:keepNext/><w:spacing w:before="0" w:after="160" w:line="240" w:lineRule="auto"/>', '<w:b/><w:sz w:val="52"/><w:szCs w:val="52"/>'),
  W('Subtitle', 'subtitle', 'NORMAL', '<w:keepNext/><w:spacing w:before="0" w:after="320"/>', '<w:color w:val="53556E"/><w:sz w:val="28"/><w:szCs w:val="28"/>'),
  W('Heading1', 'heading 1', 'NORMAL', '<w:keepNext/><w:keepLines/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/>'),
  W('Heading2', 'heading 2', 'NORMAL', '<w:keepNext/><w:keepLines/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="26"/><w:szCs w:val="26"/>'),
  W('Heading3', 'heading 3', 'NORMAL', '<w:keepNext/><w:keepLines/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="23"/><w:szCs w:val="23"/>'),
  W('Quote', 'quote', 'NORMAL', '<w:spacing w:before="120" w:after="160"/><w:ind w:left="567" w:right="567"/>', '<w:i/><w:color w:val="53556E"/>'),
]
export const HYPERLINK = '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="202995"/><w:u w:val="single"/></w:rPr></w:style>'

/** The names above, in the order a person picks from. `normal` comes first. */
export const ROLES = ['normal', ...BUILT_IN.map(s => s.name)]
export const byRole = (look: Look, role: string): StyleLook | undefined => (role === 'normal' ? look.styles.find(s => s.id === look.normal) : undefined) ?? look.styles.find(s => s.kind === 'paragraph' && s.name.toLowerCase() === role)

const DECIMAL = ['decimal', 'lowerLetter', 'lowerRoman']
const BULLETS = ['•', '◦', '▪']
const nine = (f: (i: number) => Pick<ListLevel, 'format' | 'text'>): ListLevel[] => Array.from({ length: 9 }, (_, i) => ({ ...f(i), start: 1, left: 36 * (i + 1), hanging: 18 }))
/** Lists made in the app: `bullet`, or `number:` or `clause:` and anything that sets one list apart from the others. */
export function listLook(look: Look, num: string): ListLook | undefined {
  if (num === 'bullet') return { key: 'bullet', levels: nine(i => ({ format: 'bullet', text: BULLETS[i % 3] })) }
  if (num.startsWith('number:')) return { key: num, levels: nine(i => ({ format: DECIMAL[i % 3], text: `%${i + 1}.` })) }
  if (num.startsWith('clause:')) return { key: num, levels: Array.from({ length: 9 }, (_, i) => ({ format: 'decimal', text: `${Array.from({ length: i + 1 }, (_, n) => `%${n + 1}`).join('.')}.`, start: 1, left: 24 + 24 * i, hanging: 24 + 10 * i })) }
  return look.lists[num]
}

export const madeHere = (num: string) => num === 'bullet' || /^(number|clause):/.test(num)
/** Whether the second level repeats the number of the first, as in 1.1. */
export const isClause = (list: ListLook | undefined) => /%1.*%2/.test(list?.levels[1]?.text ?? '')

/** The list a paragraph is in, by itself or by its style. */
export function listOf(look: Look, attrs: Record<string, any> = {}): { num: string; level: number } | null {
  const style = attrs.num === null || attrs.num === undefined ? look.styles.find(s => s.id === (attrs.style ?? look.normal)) : undefined
  const num = attrs.num ?? style?.num
  if (!num || num === '0') return null
  return { num, level: attrs.num ? attrs.level ?? 0 : attrs.level || style?.numLevel || 0 }
}

function roman(n: number): string {
  let out = ''
  for (const [v, s] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const) while (n >= v) { out += s; n -= v }
  return out
}
function count(n: number, format: string): string {
  if (format === 'lowerLetter' || format === 'upperLetter') { const s = String.fromCharCode(97 + (n - 1) % 26).repeat(Math.floor((n - 1) / 26) + 1); return format === 'upperLetter' ? s.toUpperCase() : s }
  if (format === 'lowerRoman') return roman(n)
  if (format === 'upperRoman') return roman(n).toUpperCase()
  if (format === 'decimalZero') return String(n).padStart(2, '0')
  if (format === 'ordinal') return `${n}º`
  return String(n)
}

/** What is written before each paragraph of a list, by block id, counting from the start of a part of the document. */
export function labels(root: Node, look: Look): Map<string, { label: string; left: number; hanging: number }> {
  const out = new Map<string, { label: string; left: number; hanging: number }>()
  const counters = new Map<string, number[]>()
  const seen = new Set<string>()
  const visit = (n: Node) => {
    if (n.type !== 'paragraph') { n.content?.forEach(visit); return }
    const at = listOf(look, n.attrs)
    const list = at && listLook(look, at.num)
    const level = list?.levels[at!.level]
    if (!list || !level) return
    const c = counters.get(list.key) ?? []
    if (list.restart && !seen.has(at!.num)) c.length = 0
    seen.add(at!.num)
    counters.set(list.key, c)
    c[at!.level] = (c[at!.level] ?? level.start - 1) + 1
    c.length = at!.level + 1
    const label = level.format === 'none' ? '' : level.format === 'bullet' ? level.text
      : level.text.replace(/%(\d)/g, (_, d) => { const l = list.levels[d - 1]; return l ? count(c[d - 1] ?? l.start, l.format) : '' })
    out.set(n.attrs!.id, { label, left: level.left, hanging: level.hanging })
  }
  visit(root)
  return out
}

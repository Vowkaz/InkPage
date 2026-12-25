import { type AnyExtension, getSchema, Mark, mergeAttributes, Node } from '@tiptap/core'
import Bold from '@tiptap/extension-bold'
import Document from '@tiptap/extension-document'
import Italic from '@tiptap/extension-italic'
import Link from '@tiptap/extension-link'
import Strike from '@tiptap/extension-strike'
import { Table, TableCell, TableRow } from '@tiptap/extension-table'
import Text from '@tiptap/extension-text'
import Underline from '@tiptap/extension-underline'
import type { Schema } from '@tiptap/pm/model'
import { cssText, fontName, HIGHLIGHTS, paraCss, runCss } from './look.ts'
import { cellCss, tableCss } from './table.ts'
import type { Look } from './types.ts'

/*
 * The document. A paragraph is flat, as in Word: its style and its place in a list are attributes, not nesting.
 * What the app does not know about a piece stays with it as the XML of the file (`ppr`, `xml`...), and goes back on export.
 */
export interface SchemaOptions {
  /** The address of an image of the document. */
  media: (path: string) => string
  /** Tells this document from others. Ids and XML that are pasted only count in the document they were copied from. */
  owner: string
  look: () => Look | null
}

const px = (v: string | null) => (v && parseFloat(v) > 0 ? Math.round(parseFloat(v)) : null)

export function extensions(o: SchemaOptions): AnyExtension[] {
  /** An attribute that only the app understands. */
  const own = (name: string, initial: unknown = null) => ({
    [name]: {
      default: initial,
      parseHTML: (el: HTMLElement) => {
        if (el.closest?.('[data-ink]')?.getAttribute('data-ink') !== o.owner) return initial
        const v = el.getAttribute(`data-${name}`)
        try { return v === null ? initial : JSON.parse(v) } catch { return initial }
      },
      renderHTML: (a: Record<string, unknown>) => (a[name] === null || a[name] === undefined || a[name] === '' ? {} : { [`data-${name}`]: JSON.stringify(a[name]), 'data-ink': o.owner }),
    },
  })
  const styled = (css: ReturnType<typeof runCss>) => { const style = cssText(css); return { ...(style && { style }), ...(css.color && { 'data-c': '' }), ...(css.fill && { 'data-f': '' }) } }
  const inside = (tag: string) => Object.assign({ default: null }, { parseHTML: (el: HTMLElement) => el.getAttribute(tag) })

  const Paragraph = Node.create({
    name: 'paragraph', group: 'block', content: 'inline*', priority: 1000,
    addAttributes: () => ({ ...own('id'), ...own('style'), ...own('num'), ...own('level', 0), ...own('ppr', ''), ...own('sect'),
      align: { default: null, parseHTML: (el: HTMLElement) => (/^(left|center|right|justify)$/.exec(el.style?.textAlign ?? '')?.[0] ?? null), renderHTML: () => ({}) } }),
    parseHTML() {
      const heading = (n: number) => o.look()?.styles.find(s => s.kind === 'paragraph' && s.level === n)?.id ?? null
      return [{ tag: 'p' },
        ...[1, 2, 3, 4, 5, 6].map(n => ({ tag: `h${n}`, getAttrs: (el: HTMLElement) => (el.hasAttribute('data-style') ? null : { style: heading(Math.min(n, 3)) }) })),
        { tag: 'li', getAttrs: (el: HTMLElement) => {
          let level = -1
          for (let p = el.parentElement; p; p = p.parentElement) if (/^(OL|UL)$/.test(p.tagName)) level++
          return { num: el.parentElement?.tagName === 'OL' ? 'number:pasted' : 'bullet', level: Math.max(0, Math.min(level, 8)) }
        } }]
    },
    renderHTML({ node, HTMLAttributes }) {
      const { style, ppr, align } = node.attrs
      const look = o.look()
      const level = look?.styles.find(s => s.id === (style ?? look.normal))?.level
      const css = { ...paraCss(ppr), ...(align && { align }) }
      return [level && level < 7 ? `h${level}` : 'p', mergeAttributes(HTMLAttributes, { 'data-s': style ?? look?.normal ?? '', ...(css.pageBreak && { 'data-break': '' }) }, styled(css)), 0]
    },
  })

  /** A block the app cannot edit, such as a table of contents. It can be moved or deleted. */
  const Locked = Node.create({
    name: 'locked', group: 'block', atom: true, selectable: true, draggable: true,
    addAttributes: () => ({ ...own('id'), ...own('xml', ''), ...own('text', ''), ...own('kind', '') }),
    parseHTML: () => [{ tag: 'div[data-locked]' }],
    renderHTML: ({ node, HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-locked': node.attrs.kind, class: node.attrs.text || node.attrs.kind !== 'mark' ? 'locked' : 'unseen' }), node.attrs.text],
  })

  /** The same inside a line: a field, a footnote, a bookmark. `wrap` says whether it goes inside a run. */
  const Raw = Node.create({
    name: 'raw', group: 'inline', inline: true, atom: true,
    addAttributes: () => ({ ...own('xml', ''), ...own('text', ''), ...own('kind', ''), ...own('wrap', 'run') }),
    parseHTML: () => [{ tag: 'span[data-raw]' }],
    renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-raw': node.attrs.kind, class: node.attrs.text ? 'raw' : 'unseen' }), node.attrs.text],
  })

  /** `place` is where the person put it. Without one, it is where the file says. */
  const Image = Node.create({
    name: 'image', group: 'inline', inline: true, atom: true, draggable: true,
    addAttributes: () => ({ ...own('media'), ...own('xml', ''), ...own('place'), width: { default: null, parseHTML: (el: HTMLElement) => px(el.getAttribute('width')) }, height: { default: null, parseHTML: (el: HTMLElement) => px(el.getAttribute('height')) },
      alt: { ...inside('alt'), default: '' } }),
    // Only images of this document: one from another page would be fetched from there every time it opens.
    parseHTML: () => [{ tag: 'img[data-media]', getAttrs: (el: HTMLElement) => (el.getAttribute('data-ink') === o.owner ? null : false) }],
    renderHTML: ({ node, HTMLAttributes }) => ['img', mergeAttributes(HTMLAttributes, { src: o.media(node.attrs.media), ...(node.attrs.width && { style: `aspect-ratio:${node.attrs.width}/${node.attrs.height}` }) })],
  })

  const HardBreak = Node.create({
    name: 'hardBreak', group: 'inline', inline: true, selectable: false, linebreakReplacement: true,
    addAttributes: () => ({ kind: { default: 'line', parseHTML: (el: HTMLElement) => el.getAttribute('data-kind') ?? 'line', renderHTML: a => (a.kind === 'line' ? {} : { 'data-kind': a.kind }) } }),
    parseHTML: () => [{ tag: 'br' }, { tag: 'span[data-kind]' }],
    renderHTML: ({ node, HTMLAttributes }) => (node.attrs.kind === 'line' ? ['br', HTMLAttributes] : ['span', mergeAttributes(HTMLAttributes, { class: 'pagebreak' }), ['br']]),
  })

  const simple = (name: string, attribute: string, css: (v: any) => ReturnType<typeof runCss>, read: (el: HTMLElement) => unknown) => Mark.create({
    name, addAttributes: () => ({ [attribute]: { default: null, renderHTML: () => ({}) } }),
    parseHTML: () => [{ tag: 'span', consuming: false, getAttrs: (el: HTMLElement) => { const v = !el.hasAttribute('data-run') && read(el); return v ? { [attribute]: v } : false } }],
    renderHTML: ({ mark }) => ['span', styled(css(mark.attrs[attribute])), 0],
  })
  const toHex = (v: string) => { const m = /^rgba?\((\d+), ?(\d+), ?(\d+)(?:, ?1)?\)$/.exec(v); return m ? `#${m.slice(1).map(x => Number(x).toString(16).padStart(2, '0')).join('')}` : /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null }

  /** Properties of the text that the app only keeps. It comes first, so that what the person picks wins over it. */
  const Run = Mark.create({
    name: 'run', priority: 900, addAttributes: () => own('xml', ''),
    parseHTML: () => [{ tag: 'span[data-run]' }],
    renderHTML: ({ mark, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-run': /<w:rStyle w:val="([^"]*)"/.exec(mark.attrs.xml)?.[1] ?? '' }, styled(runCss(mark.attrs.xml, o.look()?.fonts))), 0],
  })
  /** Text somebody added with change tracking on. */
  const Tracked = Mark.create({
    name: 'tracked', priority: 950, inclusive: false, addAttributes: () => own('by'),
    parseHTML: () => [{ tag: 'ins[data-by]' }],
    renderHTML: ({ HTMLAttributes }) => ['ins', HTMLAttributes, 0],
  })

  /** The properties of a table, which also say how its lines look. The view of a table only knows what its attributes render. */
  const { tpr } = own('tpr', '')
  const lined = { ...tpr, renderHTML: (a: Record<string, any>) => { const style = tableCss(a.tpr ?? ''); return { ...tpr.renderHTML(a), ...(style && { style, 'data-lines': '' }) } } }

  return [
    Document, Text, Paragraph, Locked, Raw, Image, HardBreak,
    Table.extend({ addAttributes() { return { ...this.parent?.(), ...own('id'), tpr: lined, ...own('plain', false) } } }).configure({ resizable: true, cellMinWidth: 24, renderWrapper: false }),
    TableRow.extend({ content: 'tableCell+', addAttributes() { return { ...this.parent?.(), ...own('rpr', '') } } }),
    TableCell.extend({
      addAttributes() { return { ...this.parent?.(), ...own('cpr', ''), ...own('fill'), ...own('wide') } },
      parseHTML: () => [{ tag: 'td' }, { tag: 'th' }],
      renderHTML({ node, HTMLAttributes }) { return ['td', mergeAttributes(HTMLAttributes, node.attrs.fill ? styled({ fill: node.attrs.fill }) : {}, cellCss(node.attrs.cpr) ? { style: cellCss(node.attrs.cpr) } : {}), 0] },
    }),
    Tracked, Run, Link.configure({ openOnClick: false, defaultProtocol: 'https', HTMLAttributes: { target: null, rel: 'noopener noreferrer' } }),
    Bold.configure(), Italic, Underline, Strike,
    simple('color', 'hex', v => ({ color: v }), el => toHex(el.style.color)),
    simple('highlight', 'name', v => ({ fill: HIGHLIGHTS[v] }), el => Object.entries(HIGHLIGHTS).find(([, h]) => h === toHex(el.style.backgroundColor))?.[0]),
    simple('size', 'pt', v => ({ size: v }), el => (/^[\d.]+pt$/.test(el.style.fontSize) ? Math.round(parseFloat(el.style.fontSize) * 2) / 2 : null)),
    simple('font', 'name', v => ({ font: v }), el => (el.closest('[data-ink]') ? fontName(el.style.fontFamily.split(',')[0]) : null)),
    simple('script', 'at', v => ({ script: v }), el => (/^(super|sub)$/.exec(el.style.verticalAlign)?.[0])),
  ]
}

let made: Schema | undefined
/** For checking a document outside the editor. */
export const schema = () => made ??= getSchema(extensions({ media: p => p, owner: '', look: () => null }))

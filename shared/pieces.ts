import { setSpace } from './para.ts'
import { newId } from './text.ts'
import type { Node } from './types.ts'

/* Ready pieces of a document, for the toolbar and for the scripts. */

/** The number of the page or how many there are. Word and LibreOffice count them, so the screen only shows a sign. */
export const pageField = (what: 'page' | 'pages'): Node => ({ type: 'raw', attrs: { text: '#', kind: 'field', wrap: 'run',
  xml: `<w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve"> ${what === 'page' ? 'PAGE' : 'NUMPAGES'} </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/>` } })

const border = (side: 'top' | 'bottom', space: number) => `<w:pBdr><w:${side} w:val="single" w:sz="6" w:space="${space}" w:color="auto"/></w:pBdr>`
/** The property that draws a line across the page under an empty paragraph. */
export const RULE = border('bottom', 1)

/** Places to sign, two on each row. Each one is the lines written under the line to sign on. `room` is the width in pixels. */
export function signatures(people: string[][], room: number): Node {
  const columns = Math.min(2, people.length)
  const cell = (lines?: string[]): Node => ({ type: 'tableCell', attrs: { colwidth: [Math.round(room / columns)] }, content: (lines?.length ? lines : ['']).map((text, i) => ({
    type: 'paragraph', attrs: { id: newId(), align: 'center', ppr: `<w:keepNext/>${lines && !i ? border('top', 4) : ''}${setSpace('', { line: 1, before: lines && !i ? 48 : 0, after: 0, left: 12, right: 12 })}` },
    ...(text && { content: [{ type: 'text', text }] }),
  })) })
  return { type: 'table', attrs: { id: newId(), plain: true }, content: Array.from({ length: Math.ceil(people.length / columns) }, (_, r) => ({ type: 'tableRow', attrs: { rpr: '<w:cantSplit/>' }, content: Array.from({ length: columns }, (_, c) => cell(people[r * columns + c])) })) }
}

import { expect, it } from 'vitest'
import { changesBetween, compare, lost, summarise } from '../server/diff.ts'
import type { Node, Snapshot } from '../shared/types.ts'

const para = (id: string, text: string, marks?: object[]): Node => ({ type: 'paragraph', attrs: { id }, content: text ? [{ type: 'text', text, ...(marks && { marks }) } as Node] : [] })
const doc = (...content: Node[]): Snapshot => ({ body: { type: 'doc', content }, header: null, footer: null })

it('compares by whole words', () => {
  expect(compare('Pay in 10 days.', 'Pay in 15 days.')).toEqual({ ranges: [[7, 9]], gone: [{ at: 7, text: '10' }] })
  expect(compare('One two', 'One big two')).toEqual({ ranges: [[4, 8]], gone: [] })
  expect(compare('ação já', 'ação')).toEqual({ ranges: [], gone: [{ at: 4, text: ' já' }] })
})
it('does not cut a rewritten sentence at every space', () => {
  const { ranges } = compare('alpha beta gamma delta', 'uno dos tres cuatro')
  expect(ranges).toEqual([[0, 19]])
})
it('gives back the new text from the old one', () => {
  const [a, b] = ['The quick brown fox jumps over the lazy dog', 'A quick red fox leaps over the very lazy cat today']
  const { ranges, gone } = compare(a, b)
  let kept = b
  for (const [x, y] of [...ranges].reverse()) kept = kept.slice(0, x) + '\0'.repeat(y - x) + kept.slice(y)
  let old = ''
  for (let i = 0; i <= b.length; i++) { old += gone.filter(g => g.at === i).map(g => g.text).join(''); if (i < b.length && kept[i] !== '\0') old += b[i] }
  expect(old).toBe(a)
})
it('tells added, changed, moved, formatted and removed blocks apart', () => {
  const before = doc(para('a', 'A'), para('b', 'B'), para('c', 'C'), para('d', 'D'), para('e', 'E'))
  const after = doc(para('d', 'D'), para('a', 'A'), para('x', 'New'), para('b', 'B2'), para('e', 'E', [{ type: 'bold' }]))
  const changes = changesBetween(before, after)
  expect(changes.map(c => [c.id, c.kind])).toEqual([['d', 'moved'], ['x', 'added'], ['b', 'changed'], ['e', 'format'], ['c', 'removed']])
  expect(changes.at(-1)).toMatchObject({ text: 'C', after: 'b' })
  expect(summarise(changes)).toEqual(['Added 1 paragraph', 'Rewrote 1 paragraph', 'Formatted 1 paragraph', 'Moved 1 paragraph', 'Removed 1 paragraph'])
})
it('lists numbers and names that are gone', () => {
  expect(lost(doc(para('a', 'Paid by João Silva on 10/02/2026, R$ 1.500,00.')), doc(para('a', 'paid by joão on 10/02/2026.')))).toEqual(['1.500,00', 'Silva'])
})

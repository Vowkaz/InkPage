import type { Node, Part, Snapshot } from './types.ts'

export const PARTS: Part[] = ['body', 'header', 'footer']
/** Stands for an image or a locked piece inside a text, so that positions match those of the editor. */
export const ATOM = '\ufffc'

export const inlineText = (n: Node): string => (n.content ?? []).map(c => (c.type === 'text' ? c.text! : c.type === 'hardBreak' ? '\n' : ATOM)).join('')
/** The text as a person reads it. */
export const readable = (n: Node): string => (n.type === 'text' ? n.text! : n.type === 'hardBreak' ? '\n' : n.type === 'raw' || n.type === 'locked' ? n.attrs?.text ?? ''
  : n.type === 'image' ? '' : (n.content ?? []).map(readable).join(n.type === 'paragraph' ? '' : n.type === 'tableRow' ? '\t' : '\n'))

/** Every block with an id, in order, tables before what is inside them. */
export function* walk(root: Node | null): Generator<{ node: Node; parent: Node; index: number }> {
  if (!root) return
  for (const [index, node] of (root.content ?? []).entries()) {
    if (node.attrs && 'id' in node.attrs) yield { node, parent: root, index }
    if (node.type !== 'paragraph') yield* walk(node)
  }
}
export const blocksOf = (s: Snapshot) => PARTS.flatMap(part => [...walk(s[part])].map(b => ({ ...b, part })))

export const newId = () => `x${Math.random().toString(36).slice(2, 9)}`

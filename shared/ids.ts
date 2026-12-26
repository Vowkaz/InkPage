import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transform } from '@tiptap/pm/transform'
import { newId } from './text.ts'

const ID = /^[a-z][\w-]{0,40}$/i

/** Gives an id of its own to every block that has none, or the one of another. `taken` are those of the other parts. Null when all is well. */
export function fixIds<T extends Transform>(doc: PMNode, make: () => T, taken: Set<string> = new Set()): T | null {
  const seen = new Map<string, { node: PMNode; pos: number }>()
  let tr: T | null = null
  const set = (pos: number, attrs: object) => { tr ??= make(); tr.setNodeMarkup(pos, undefined, { ...tr.doc.nodeAt(pos)!.attrs, ...attrs }) }
  doc.descendants((node, pos) => {
    if ('id' in node.attrs) {
      const { id } = node.attrs, first = seen.get(id)
      if (typeof id !== 'string' || !ID.test(id) || taken.has(id)) set(pos, { id: newId() })
      else if (!first) seen.set(id, { node, pos })
      else {
        if (first.node.attrs.sect && node.attrs.sect) set(first.pos, { sect: null })
        if (!first.node.content.size && node.content.size) { set(first.pos, { id: newId() }); seen.set(id, { node, pos }) } else set(pos, { id: newId() })
      }
    }
    return node.type.name !== 'paragraph'
  })
  return tr
}

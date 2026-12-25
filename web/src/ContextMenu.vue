<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { isCorner, PLACES, placeOf } from '../../shared/image.ts'
import type { Look, Part } from '../../shared/types.ts'
import { clearFormat, evenTable, imageAt, joinCells, linkAt, putImage, run, tableAt } from './editing.ts'
import { type Key, keysOf } from './keys.ts'
import { t } from './lang.ts'

const props = defineProps<{ editor: Editor; look: Look; part: Part; at: { x: number; y: number } }>()
const emit = defineEmits<{ close: []; link: []; paste: []; describe: [] }>()

interface Item { label: string; keys?: string; on?: boolean; off?: boolean; title?: string; go: () => unknown }
const chain = () => props.editor.chain().focus()
/** Cutting and copying go through the browser, which asks the editor what to take. */
const native = (what: 'cut' | 'copy') => () => { props.editor.view.focus(); document.execCommand(what) }
const item = (k: Key & keyof typeof t.value.menu, go: () => unknown): Item => ({ label: t.value.menu[k] as string, keys: keysOf(k), go })

/** What can be done with what is selected. Each list is set apart from the next by a line. */
const groups = computed<Item[][]>(() => {
  const { state } = props.editor, w = t.value, tools = w.tools
  const image = imageAt(state), table = tableAt(state), link = linkAt(state)
  const clip = [...(state.selection.empty ? [] : [item('cut', native('cut')), item('copy', native('copy'))]), item('paste', () => emit('paste'))]
  if (image) {
    const place = placeOf(image.node.attrs), corners = props.part === 'body' && !table
    return [clip,
      PLACES.map(p => ({ label: w.image.places[p], on: p === place, off: isCorner(p) && !corners, title: isCorner(p) && !corners ? w.image.cornerHint : undefined, go: () => { props.editor.view.focus(); putImage(props.editor, p) } })),
      [{ label: w.image.describe, go: () => emit('describe') }, { label: w.image.remove, go: () => chain().deleteSelection().run() }]]
  }
  const words: Item[] = state.selection.empty ? [] : [
    ...(['bold', 'italic', 'underline'] as const).map(m => ({ label: tools[m], keys: keysOf(m), on: props.editor.isActive(m), go: () => chain().toggleMark(m).run() })),
    { label: tools.plain, go: () => run(props.editor, clearFormat) },
  ]
  const to: string = link?.attrs.href ?? ''
  const links: Item[] = link ? [
    // An address of the file itself is a place in it, and there is no page to open.
    ...(/^(https?:|mailto:)/i.test(to) ? [{ label: w.menu.openLink, title: to, go: () => { window.open(to, '_blank', 'noopener,noreferrer') } }] : []),
    { label: w.menu.editLink, keys: keysOf('link'), go: () => emit('link') },
    { label: w.linkRemove, go: () => chain().extendMarkRange('link').unsetLink().run() },
  ] : state.selection.empty || table?.canMerge ? [] : [{ label: w.menu.addLink, keys: keysOf('link'), go: () => emit('link') }]
  return [clip, words, links, ...(table ? [
    [{ label: tools.rowAbove, go: () => chain().addRowBefore().run() }, { label: tools.rowBelow, go: () => chain().addRowAfter().run() },
      { label: tools.columnLeft, go: () => chain().addColumnBefore().run() }, { label: tools.columnRight, go: () => chain().addColumnAfter().run() }],
    [...(table.canMerge ? [{ label: tools.merge, go: () => run(props.editor, (s, tr) => joinCells(s, tr, 'merge')) }] : []), ...(table.canSplit ? [{ label: tools.split, go: () => run(props.editor, (s, tr) => joinCells(s, tr, 'split')) }] : []),
      { label: tools.even, go: () => run(props.editor, evenTable) }],
    [{ label: tools.rowRemove, go: () => chain().deleteRow().run() }, { label: tools.columnRemove, go: () => chain().deleteColumn().run() }, { label: tools.tableRemove, go: () => chain().deleteTable().run() }],
  ] : [])].filter(g => g.length)
})

const box = useTemplateRef('box')
const spot = ref({ left: '0px', top: '0px' })
const buttons = () => [...box.value!.querySelectorAll<HTMLElement>('button:not([aria-disabled=true])')]
function choose(i: Item) { if (i.off) return; emit('close'); i.go() }
function leave() { emit('close'); props.editor.view.focus() }
function keys(e: KeyboardEvent) {
  const all = buttons(), at = all.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: at - 1 + (at < 0 ? 1 : 0), Home: 0, End: -1 }[e.key]
  if (to !== undefined) all.at(to % all.length)?.focus()
  else if (e.key === 'Escape' || e.key === 'Tab') leave()
  else return
  e.preventDefault()
  e.stopPropagation()
}
const outside = (e: Event) => { if (!box.value?.contains(e.target as globalThis.Node)) emit('close') }
const gone = () => emit('close')
onMounted(async () => {
  await nextTick()
  const { offsetWidth: w, offsetHeight: h } = box.value!
  spot.value = { left: `${Math.max(8, Math.min(props.at.x, innerWidth - w - 8))}px`, top: `${Math.max(8, Math.min(props.at.y, innerHeight - h - 8))}px` }
  await nextTick()
  buttons()[0]?.focus({ preventScroll: true })
  addEventListener('pointerdown', outside, true)
  addEventListener('wheel', outside, { passive: true })
  addEventListener('resize', gone)
  addEventListener('blur', gone)
})
onBeforeUnmount(() => {
  removeEventListener('pointerdown', outside, true)
  removeEventListener('wheel', outside)
  removeEventListener('resize', gone)
  removeEventListener('blur', gone)
})
</script>

<template>
  <div ref="box" class="context" role="menu" :aria-label="t.menu.label" :style="spot" @keydown="keys" @contextmenu.prevent>
    <div v-for="(g, n) in groups" :key="n" role="group">
      <button v-for="i in g" :key="i.label" type="button" :role="i.on === undefined ? 'menuitem' : 'menuitemcheckbox'" tabindex="-1" :aria-checked="i.on" :aria-disabled="i.off" :title="i.title" @click="choose(i)"><span>{{ i.label }}</span><kbd v-if="i.keys">{{ i.keys }}</kbd></button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { computed } from 'vue'
import { byRole, paraCss, ROLES } from '../../shared/look.ts'
import type { Look } from '../../shared/types.ts'
import { clearFormat, dressAt, listKind, run, setStyle, shiftLevel, toggleList } from './editing.ts'
import { t } from './lang.ts'

const props = defineProps<{ editor?: Editor; /** Goes up when the editor changes, which Vue does not see. */ tick: number; look: Look; locked: boolean; used: string[] }>()
defineEmits<{ link: []; image: []; find: [] }>()

const styles = computed(() => {
  const roles = ROLES.flatMap(r => { const s = byRole(props.look, r); return s ? [{ id: s.id, name: t.value.tools[r as 'normal'] }] : [] })
  return [...roles, ...props.used.filter(id => !roles.some(r => r.id === id)).map(id => ({ id, name: props.look.styles.find(s => s.id === id)?.name ?? id }))]
})
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72]
const ALIGN = ['left', 'center', 'right', 'justify'] as const

const now = computed(() => {
  void props.tick
  const e = props.editor
  if (!e) return null
  const { selection } = e.state
  const p = selection.$from.parent
  const style: string = p.attrs.style ?? props.look.normal
  const image = selection instanceof NodeSelection && selection.node.type.name === 'image' ? selection.node : null
  return {
    ...dressAt(e.state, props.look), style, image, table: e.isActive('table'), list: p.type.name === 'paragraph' ? listKind(props.look, p.attrs) : null,
    align: p.attrs.align ?? paraCss(p.attrs.ppr ?? '').align ?? props.look.styles.find(s => s.id === style)?.css.align ?? 'left',
    on: Object.fromEntries(['bold', 'italic', 'underline', 'strike', 'highlight', 'link'].map(m => [m, e.isActive(m)])),
  }
})
const sizes = computed(() => [...new Set([...SIZES, now.value?.size ?? 11])].sort((a, b) => a - b))

const chain = () => props.editor!.chain().focus()
const value = (e: Event) => (e.target as HTMLInputElement).value
const pickStyle = (id: string) => run(props.editor!, (s, tr) => setStyle(s, tr, props.look, id))
const align = (v: string) => run(props.editor!, (s, tr) => { for (const r of s.selection.ranges) s.doc.nodesBetween(r.$from.pos, r.$to.pos, (n, pos) => { if (n.type.name === 'paragraph') tr.setNodeMarkup(pos, undefined, { ...n.attrs, align: v }) }) })
const list = (kind: 'bullet' | 'number') => run(props.editor!, (s, tr) => toggleList(s, tr, props.look, kind))
const level = (by: number) => run(props.editor!, (s, tr) => shiftLevel(s, tr, props.look, by))
const table = () => chain().insertContent({ type: 'table', content: Array.from({ length: 3 }, () => ({ type: 'tableRow', content: Array.from({ length: 3 }, () => ({ type: 'tableCell', content: [{ type: 'paragraph' }] })) })) }).run()
const alt = (v: string) => props.editor!.commands.updateAttributes('image', { alt: v })
const MARKS = [['bold', 'B'], ['italic', 'I'], ['underline', 'U'], ['strike', 'S']] as const
</script>

<template>
  <!-- The text keeps the focus, and what is selected in it, while its buttons are used. -->
  <div class="tools" role="toolbar" :aria-label="t.tools.label" @mousedown="($event.target as HTMLElement).closest('button') && $event.preventDefault()">
    <fieldset v-if="now" :disabled="locked">
      <select class="pick" :aria-label="t.tools.style" :title="t.tools.style" :value="now.style" @change="pickStyle(value($event))"><option v-for="s in styles" :key="s.id" :value="s.id">{{ s.name }}</option></select>
      <select class="pick" :aria-label="t.tools.size" :title="t.tools.size" :value="now.size" @change="chain().setMark('size', { pt: Number(value($event)) }).run()"><option v-for="s in sizes" :key="s">{{ s }}</option></select>
      <span class="set">
        <button v-for="[m, l] in MARKS" :key="m" type="button" class="btn quiet tool" :class="m" :aria-pressed="now.on[m]" :aria-label="t.tools[m]" :title="t.tools[m]" @click="chain().toggleMark(m).run()"><span>{{ l }}</span></button>
        <label class="btn quiet tool ink" :title="t.tools.color"><span :style="{ '--now': now.color ?? 'var(--ink)' }">A</span><input type="color" :aria-label="t.tools.color" :value="now.color ?? '#000000'" @change="chain().setMark('color', { hex: value($event) }).run()"></label>
        <button type="button" class="btn quiet tool" :aria-pressed="now.on.highlight" :title="t.tools.highlight" :aria-label="t.tools.highlight" @click="chain().toggleMark('highlight', { name: 'yellow' }).run()"><mark>ab</mark></button>
        <button type="button" class="btn quiet tool" :title="t.tools.plain" :aria-label="t.tools.plain" @click="run(editor!, clearFormat)">x</button>
      </span>
      <span class="set">
        <button type="button" class="btn quiet tool" :aria-pressed="now.list === 'bullet'" :title="t.tools.bullet" :aria-label="t.tools.bullet" @click="list('bullet')">•</button>
        <button type="button" class="btn quiet tool" :aria-pressed="now.list === 'number'" :title="t.tools.number" :aria-label="t.tools.number" @click="list('number')">1.</button>
        <template v-if="now.list">
          <button type="button" class="btn quiet tool" :title="t.tools.shallower" :aria-label="t.tools.shallower" @click="level(-1)">&lt;-</button>
          <button type="button" class="btn quiet tool" :title="t.tools.deeper" :aria-label="t.tools.deeper" @click="level(1)">-&gt;</button>
        </template>
      </span>
      <select class="pick" :aria-label="t.tools.align" :title="t.tools.align" :value="now.align" @change="align(value($event))"><option v-for="a in ALIGN" :key="a" :value="a">{{ t.tools[a] }}</option></select>
      <span class="set">
        <button type="button" class="btn quiet tool" :aria-pressed="now.on.link" @click="$emit('link')">{{ t.tools.link }}</button>
        <button type="button" class="btn quiet tool" @click="$emit('image')">{{ t.tools.image }}</button>
        <button v-if="!now.table" type="button" class="btn quiet tool" @click="table">{{ t.tools.table }}</button>
        <button type="button" class="btn quiet tool" @click="chain().insertContent({ type: 'hardBreak', attrs: { kind: 'page' } }).run()">{{ t.tools.pageBreak }}</button>
      </span>
      <span v-if="now.table" class="set">
        <button type="button" class="btn quiet tool" :title="t.tools.rowAdd" :aria-label="t.tools.rowAdd" @click="chain().addRowAfter().run()">+ {{ t.tools.row }}</button>
        <button type="button" class="btn quiet tool" :title="t.tools.rowRemove" :aria-label="t.tools.rowRemove" @click="chain().deleteRow().run()">- {{ t.tools.row }}</button>
        <button type="button" class="btn quiet tool" :title="t.tools.columnAdd" :aria-label="t.tools.columnAdd" @click="chain().addColumnAfter().run()">+ {{ t.tools.column }}</button>
        <button type="button" class="btn quiet tool" :title="t.tools.columnRemove" :aria-label="t.tools.columnRemove" @click="chain().deleteColumn().run()">- {{ t.tools.column }}</button>
        <button type="button" class="btn quiet tool" @click="chain().deleteTable().run()">{{ t.tools.tableRemove }}</button>
      </span>
      <input v-if="now.image" class="field alt" :value="now.image.attrs.alt" :placeholder="t.tools.alt" :aria-label="t.tools.alt" maxlength="300" @change="alt(value($event))">
    </fieldset>
    <button type="button" class="btn quiet tool find" @click="$emit('find')">{{ t.tools.find }}</button>
  </div>
</template>

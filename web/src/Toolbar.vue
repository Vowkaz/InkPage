<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { isCorner, PLACES, placeOf } from '../../shared/image.ts'
import { byRole, HIGHLIGHTS, paraCss, ROLES } from '../../shared/look.ts'
import { RULE } from '../../shared/pieces.ts'
import { BORDERS, type Borders, STANDS, type Stand } from '../../shared/table.ts'
import { newId } from '../../shared/text.ts'
import type { Look, Part } from '../../shared/types.ts'
import { clearFormat, drawBorders, dressAt, evenTable, imageAt, insertBlocks, joinCells, type ListKind, listKind, putImage, roomAt, run, scaled, setImage, setRoom, setStyle, shiftLevel, standCells, tableAt, toggleList } from './editing.ts'
import { hint } from './keys.ts'
import { t } from './lang.ts'

const props = defineProps<{ editor?: Editor; /** Goes up when the editor changes, which Vue does not see. */ tick: number; look: Look; part: Part; locked: boolean; used: string[]; canUndo: boolean; canRedo: boolean }>()
const emit = defineEmits<{ link: []; image: []; find: []; undo: []; redo: []; table: []; space: []; sign: []; pageNumber: [part: Part] }>()

const styles = computed(() => {
  const roles = ROLES.flatMap(r => { const s = byRole(props.look, r); return s ? [{ id: s.id, name: t.value.tools[r as 'normal'] }] : [] })
  return [...roles, ...props.used.filter(id => !roles.some(r => r.id === id)).map(id => ({ id, name: props.look.styles.find(s => s.id === id)?.name ?? id }))]
})
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72]
const LINES = [1, 1.15, 1.5, 2]
const FONTS = ['Archivo', 'Arial', 'Calibri', 'Cambria', 'Courier New', 'Garamond', 'Georgia', 'Tahoma', 'Times New Roman', 'Verdana']
const INKS = ['yellow', 'green', 'cyan', 'magenta', 'red', 'lightGray'] as const
const ALIGN = ['left', 'center', 'right', 'justify'] as const

const now = computed(() => {
  void props.tick
  const e = props.editor
  if (!e) return null
  const { selection } = e.state
  const p = selection.$from.parent
  const style: string = p.attrs.style ?? props.look.normal
  const line = roomAt(e.state, props.look).line
  const image = imageAt(e.state)?.node ?? null
  return {
    ...dressAt(e.state, props.look), style, image, table: tableAt(e.state), line: line && Math.round(line * 100) / 100, mark: e.getAttributes('highlight').name as string | undefined,
    sup: e.isActive('script', { at: 'super' }), sub: e.isActive('script', { at: 'sub' }), list: p.type.name === 'paragraph' ? listKind(props.look, p.attrs) : null,
    align: p.attrs.align ?? paraCss(p.attrs.ppr ?? '').align ?? props.look.styles.find(s => s.id === style)?.css.align ?? 'left',
    on: Object.fromEntries(['bold', 'italic', 'underline', 'strike', 'highlight', 'link'].map(m => [m, e.isActive(m)])),
  }
})
const fonts = computed(() => [...new Set([...FONTS, ...(now.value?.font ? [now.value.font] : [])])].sort((a, b) => a.localeCompare(b)))
const lines = computed(() => [...new Set([...LINES, ...(now.value?.line ? [now.value.line] : [])])].sort((a, b) => a - b))
const sizes = computed(() => [...new Set([...SIZES, now.value?.size ?? 11])].sort((a, b) => a - b))

const chain = () => props.editor!.chain().focus()
const value = (e: Event) => (e.target as HTMLInputElement).value
const pickStyle = (id: string) => run(props.editor!, (s, tr) => setStyle(s, tr, props.look, id))
const align = (v: string) => run(props.editor!, (s, tr) => { for (const r of s.selection.ranges) s.doc.nodesBetween(r.$from.pos, r.$to.pos, (n, pos) => { if (n.type.name === 'paragraph') tr.setNodeMarkup(pos, undefined, { ...n.attrs, align: v }) }) })
const list = (kind: ListKind) => run(props.editor!, (s, tr) => toggleList(s, tr, props.look, kind))
const level = (by: number) => run(props.editor!, (s, tr) => shiftLevel(s, tr, props.look, by))
/** The last item of the list opens the rest, and the list goes back to what the text has. */
function pickLine(e: Event) {
  const v = value(e)
  if (v !== 'more') { run(props.editor!, (s, tr) => setRoom(s, tr, { line: Number(v) })); return }
  (e.target as HTMLSelectElement).value = String(now.value?.line ?? '')
  emit('space')
}
/** The button uses the last colour that was picked. */
const ink = ref('yellow')
function pickInk(e: Event) { const name = value(e); if (name) { ink.value = name; chain().setMark('highlight', { name }).run() } else chain().unsetMark('highlight').run() }
const rule = () => run(props.editor!, (s, tr) => insertBlocks(s, tr, [{ type: 'paragraph', attrs: { id: newId(), ppr: RULE } }]))
function pickPart(e: Event) { const part = value(e) as Part; (e.target as HTMLSelectElement).value = ''; emit('pageNumber', part) }
const borders = (kind: Borders, color?: string) => run(props.editor!, (s, tr) => drawBorders(s, tr, kind, color))
const fill = (hex: string | null) => chain().setCellAttribute('fill', hex).run()
const join = (how: 'merge' | 'split') => run(props.editor!, (s, tr) => joinCells(s, tr, how))

/* Images. Their fields keep the focus, so that the keyboard can go from one to the next. */
const CM = 96 / 2.54
const change = (attrs: Record<string, unknown>) => { const e = props.editor!; e.view.dispatch(setImage(e.state, e.state.tr, attrs)) }
const place = computed(() => now.value?.image && placeOf(now.value.image.attrs))
const corners = computed(() => props.part === 'body' && !now.value?.table)
const wide = (px: number) => { if (px > 0) change(scaled(now.value!.image!, px)) }
const room = () => { const { width, left, right } = props.look.page; return (width - left - right) * 4 / 3 }
function original() {
  const e = props.editor!
  const img = (e.view.nodeDOM(e.state.selection.from) as HTMLElement | null)?.querySelector('img')
  if (!img?.naturalWidth) return
  const width = Math.min(img.naturalWidth, Math.round(room()))
  change({ width, height: Math.max(1, Math.round(width * img.naturalHeight / img.naturalWidth)) })
}

/* The tabs. The one of images comes with an image, and leaves with it. */
type Tab = 'home' | 'insert' | 'table' | 'image'
const tab = ref<Tab>('home')
const tabs = computed<Tab[]>(() => ['home', 'insert', 'table', ...(now.value?.image ? ['image' as const] : [])])
let before: Tab = 'home'
watch(() => !!now.value?.image, on => { if (on) { before = tab.value; tab.value = 'image' } else if (tab.value === 'image') tab.value = before })

/** The bar never gets lower while the window has the same width, or the page would jump from one tab to the next. */
const tools = useTemplateRef('tools')
const tall = ref(0)
const bar = useTemplateRef('bar')
let seen: ResizeObserver, width = 0
onMounted(() => {
  seen = new ResizeObserver(() => { const now = bar.value!.offsetWidth; if (now !== width) { width = now; tall.value = 0 } void nextTick(() => { if (tools.value) tall.value = Math.max(tall.value, tools.value.offsetHeight) }) })
  seen.observe(bar.value!)
})
onBeforeUnmount(() => seen.disconnect())
function slide(e: KeyboardEvent) {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  if (!by) return
  e.preventDefault()
  tab.value = tabs.value[(tabs.value.indexOf(tab.value) + by + tabs.value.length) % tabs.value.length]
  const bar = e.currentTarget as HTMLElement
  requestAnimationFrame(() => bar.querySelector<HTMLElement>('[aria-selected=true]')?.focus())
}
defineExpose({
  open: (t: Tab) => { tab.value = t },
  focus: () => bar.value!.querySelector<HTMLElement>('[aria-selected=true]')?.focus(),
  describe: async () => { tab.value = 'image'; await nextTick(); bar.value!.querySelector<HTMLElement>('.alt')?.focus() },
})
const MARKS = [['bold', 'B'], ['italic', 'I'], ['underline', 'U'], ['strike', 'S']] as const
</script>

<template>
  <!-- The text keeps the focus, and what is selected in it, while its buttons are used. -->
  <div ref="bar" class="toolbar" @mousedown="($event.target as HTMLElement).closest('button') && $event.preventDefault()">
    <div class="tabbar">
      <div class="set" role="tablist" :aria-label="t.tools.label" :title="t.tools.keys" aria-keyshortcuts="Alt+F10" @keydown="slide">
        <button v-for="k in tabs" :id="`tab-${k}`" :key="k" type="button" class="tab" role="tab" :aria-selected="tab === k" :tabindex="tab === k ? 0 : -1" aria-controls="tools" @click="tab = k">{{ t.tools.tabs[k] }}</button>
      </div>
      <div class="end">
        <button type="button" class="btn quiet tool" :disabled="!canUndo" :title="hint(t.undo, 'undo')" @click="emit('undo')">{{ t.undo }}</button>
        <button type="button" class="btn quiet tool" :disabled="!canRedo" :title="hint(t.redo, 'redo')" @click="emit('redo')">{{ t.redo }}</button>
        <button type="button" class="btn quiet tool" :title="hint(t.tools.find, 'find')" @click="emit('find')">{{ t.tools.find }}</button>
      </div>
    </div>
    <div id="tools" ref="tools" class="tools" :style="{ minHeight: tall ? `${tall}px` : undefined }" role="tabpanel" :aria-labelledby="`tab-${tab}`">
      <fieldset v-if="now" :disabled="locked">
        <template v-if="tab === 'home'">
          <select class="pick" :aria-label="t.tools.style" :title="t.tools.style" :value="now.style" @change="pickStyle(value($event))"><option v-for="s in styles" :key="s.id" :value="s.id">{{ s.name }}</option></select>
          <select class="pick" :aria-label="t.tools.font" :title="t.tools.font" :value="now.font" @change="chain().setMark('font', { name: value($event) }).run()"><option v-for="f in fonts" :key="f">{{ f }}</option></select>
          <select class="pick" :aria-label="t.tools.size" :title="t.tools.size" :value="now.size" @change="chain().setMark('size', { pt: Number(value($event)) }).run()"><option v-for="s in sizes" :key="s">{{ s }}</option></select>
          <span class="set">
            <button v-for="[m, l] in MARKS" :key="m" type="button" class="btn quiet tool" :class="m" :aria-pressed="now.on[m]" :aria-label="t.tools[m]" :title="hint(t.tools[m], m)" @click="chain().toggleMark(m).run()"><span>{{ l }}</span></button>
            <button type="button" class="btn quiet tool" :aria-pressed="now.sup" :title="hint(t.tools.sup, 'sup')" :aria-label="t.tools.sup" @click="chain().toggleMark('script', { at: 'super' }).run()">x²</button>
            <button type="button" class="btn quiet tool" :aria-pressed="now.sub" :title="hint(t.tools.sub, 'sub')" :aria-label="t.tools.sub" @click="chain().toggleMark('script', { at: 'sub' }).run()">x₂</button>
          </span>
          <span class="set">
            <label class="btn quiet tool ink" :title="t.tools.color"><span :style="{ '--now': now.color ?? 'var(--ink)' }">A</span><input type="color" :aria-label="t.tools.color" :value="now.color ?? '#000000'" @change="chain().setMark('color', { hex: value($event) }).run()"></label>
            <button type="button" class="btn quiet tool ink" :aria-pressed="now.on.highlight" :title="t.tools.highlight" :aria-label="t.tools.highlight" @click="chain().toggleMark('highlight', { name: ink }).run()"><span :style="{ '--now': HIGHLIGHTS[now.mark ?? ink] }">ab</span></button>
            <select class="pick" :aria-label="t.tools.markColor" :title="t.tools.markColor" :value="now.mark ?? ''" @change="pickInk"><option value="">{{ t.tools.noColor }}</option><option v-for="c in INKS" :key="c" :value="c">{{ t.tools.inks[c] }}</option></select>
            <button type="button" class="btn quiet tool" :title="t.tools.plain" :aria-label="t.tools.plain" @click="run(editor!, clearFormat)">{{ t.tools.clear }}</button>
          </span>
          <span class="set">
            <button type="button" class="btn quiet tool" :aria-pressed="now.list === 'bullet'" :title="hint(t.tools.bullet, 'bullet')" :aria-label="t.tools.bullet" @click="list('bullet')">•</button>
            <button type="button" class="btn quiet tool" :aria-pressed="now.list === 'number'" :title="hint(t.tools.number, 'number')" :aria-label="t.tools.number" @click="list('number')">1.</button>
            <button type="button" class="btn quiet tool" :aria-pressed="now.list === 'clause'" :title="hint(t.tools.clause, 'clause')" :aria-label="t.tools.clause" @click="list('clause')">1.1</button>
            <template v-if="now.list">
              <button type="button" class="btn quiet tool" :title="t.tools.shallower" :aria-label="t.tools.shallower" @click="level(-1)">&lt;-</button>
              <button type="button" class="btn quiet tool" :title="t.tools.deeper" :aria-label="t.tools.deeper" @click="level(1)">-&gt;</button>
            </template>
          </span>
          <select class="pick" :aria-label="t.tools.align" :title="t.tools.align" :value="now.align" @change="align(value($event))"><option v-for="a in ALIGN" :key="a" :value="a">{{ t.tools[a] }}</option></select>
          <select class="pick" :aria-label="t.space.title" :title="t.space.title" :value="now.line ?? ''" @change="pickLine"><option v-if="!now.line" value="" disabled>{{ t.space.title }}</option><option v-for="l in lines" :key="l" :value="l">{{ t.tools.lines(l.toLocaleString(t.locale)) }}</option><option value="more">{{ t.tools.more }}</option></select>
        </template>
        <span v-else-if="tab === 'insert'" class="set">
          <button type="button" class="btn quiet tool" :aria-pressed="now.on.link" :title="hint(t.tools.link, 'link')" @click="emit('link')">{{ t.tools.link }}</button>
          <button type="button" class="btn quiet tool" @click="emit('image')">{{ t.tools.image }}</button>
          <button v-if="!now.table" type="button" class="btn quiet tool" @click="emit('table')">{{ t.tools.table }}</button>
          <button type="button" class="btn quiet tool" @click="rule">{{ t.tools.rule }}</button>
          <button type="button" class="btn quiet tool" :title="hint(t.tools.pageBreak, 'pageBreak')" @click="chain().insertContent({ type: 'hardBreak', attrs: { kind: 'page' } }).run()">{{ t.tools.pageBreak }}</button>
          <select class="pick" :aria-label="t.tools.pageNumber" value="" @change="pickPart"><option value="" disabled>{{ t.tools.pageNumber }}</option><option value="header">{{ t.tools.inHeader }}</option><option value="footer">{{ t.tools.inFooter }}</option></select>
          <button v-if="!now.table" type="button" class="btn quiet tool" @click="emit('sign')">{{ t.tools.signatures }}</button>
        </span>
        <span v-else-if="tab === 'table' && !now.table" class="set">
          <button type="button" class="btn quiet tool" @click="emit('table')">{{ t.size.insertTable }}</button>
          <span class="hint">{{ t.tools.outside }}</span>
        </span>
        <template v-else-if="tab === 'table' && now.table">
          <span class="set">
            <button type="button" class="btn quiet tool" @click="chain().addRowBefore().run()">{{ t.tools.rowAbove }}</button>
            <button type="button" class="btn quiet tool" @click="chain().addRowAfter().run()">{{ t.tools.rowBelow }}</button>
            <button type="button" class="btn quiet tool" @click="chain().addColumnBefore().run()">{{ t.tools.columnLeft }}</button>
            <button type="button" class="btn quiet tool" @click="chain().addColumnAfter().run()">{{ t.tools.columnRight }}</button>
          </span>
          <span class="set">
            <button type="button" class="btn quiet tool" :disabled="!now.table.canMerge" :title="t.tools.mergeHint" @click="join('merge')">{{ t.tools.merge }}</button>
            <button type="button" class="btn quiet tool" :disabled="!now.table.canSplit" @click="join('split')">{{ t.tools.split }}</button>
            <button type="button" class="btn quiet tool" :title="t.tools.evenHint" @click="run(editor!, evenTable)">{{ t.tools.even }}</button>
          </span>
          <span class="set">
            <label class="btn quiet tool ink"><span :style="{ '--now': now.table.fill ?? 'var(--rule)' }">{{ t.tools.fill }}</span><input type="color" :aria-label="t.tools.fill" :value="now.table.fill ?? '#ffffff'" @change="fill(value($event))"></label>
            <button v-if="now.table.fill" type="button" class="btn quiet tool" @click="fill(null)">{{ t.tools.noFill }}</button>
          </span>
          <span class="set">
            <select class="pick" :aria-label="t.tools.borders" :title="t.tools.borders" :value="now.table.borders ?? ''" @change="borders(value($event) as Borders)"><option v-if="!now.table.borders" value="" disabled>{{ t.tools.borders }}</option><option v-for="b in BORDERS" :key="b" :value="b">{{ t.tools.lined[b] }}</option></select>
            <label v-if="now.table.borders !== 'none'" class="btn quiet tool ink"><span :style="{ '--now': now.table.line }">{{ t.tools.borderColor }}</span><input type="color" :aria-label="t.tools.borderColor" :value="now.table.line" @change="borders(now.table.borders ?? 'all', value($event))"></label>
          </span>
          <select class="pick" :aria-label="t.tools.stand" :title="t.tools.stand" :value="now.table.stand" @change="run(editor!, (s, tr) => standCells(s, tr, value($event) as Stand))"><option v-for="s in STANDS" :key="s" :value="s">{{ t.tools.stands[s] }}</option></select>
          <span class="set">
            <button type="button" class="btn quiet tool" @click="chain().deleteRow().run()">{{ t.tools.rowRemove }}</button>
            <button type="button" class="btn quiet tool" @click="chain().deleteColumn().run()">{{ t.tools.columnRemove }}</button>
            <button type="button" class="btn quiet tool" @click="chain().deleteTable().run()">{{ t.tools.tableRemove }}</button>
          </span>
        </template>
        <template v-else-if="now.image">
          <select class="pick place" :aria-label="t.image.position" :title="corners ? t.image.position : t.image.cornerHint" :value="place ?? ''" @change="putImage(editor!, value($event))"><option v-if="!place" value="" disabled>{{ t.image.asFile }}</option><option v-for="p in PLACES" :key="p" :value="p" :disabled="isCorner(p) && !corners">{{ t.image.places[p] }}</option></select>
          <select v-if="place === 'inline'" class="pick" :aria-label="t.tools.align" :title="t.tools.align" :value="now.align" @change="align(value($event))"><option v-for="a in ALIGN.slice(0, 3)" :key="a" :value="a">{{ t.tools[a] }}</option></select>
          <label class="measure">{{ t.image.width }}<input class="field" type="number" min="0.5" max="55" step="0.1" :value="Math.round((now.image.attrs.width ?? 300) / CM * 10) / 10" @change="wide(Number(value($event)) * CM)"></label>
          <span class="set">
            <button type="button" class="btn quiet tool" @click="original">{{ t.image.original }}</button>
            <button type="button" class="btn quiet tool" @click="wide(room())">{{ t.image.full }}</button>
          </span>
          <input class="field alt" :value="now.image.attrs.alt" :placeholder="t.tools.alt" :aria-label="t.tools.alt" maxlength="300" @change="change({ alt: value($event) })">
          <button type="button" class="btn quiet tool" @click="chain().deleteSelection().run()">{{ t.image.remove }}</button>
        </template>
      </fieldset>
    </div>
  </div>
</template>

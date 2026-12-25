<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { reactive, ref, useTemplateRef } from 'vue'
import type { Space } from '../../shared/para.ts'
import { signatures } from '../../shared/pieces.ts'
import type { Look, Node } from '../../shared/types.ts'
import { insertBlocks, roomAt, run, setRoom } from './editing.ts'
import { t } from './lang.ts'

const props = defineProps<{ editor?: Editor; look: Look }>()
const emit = defineEmits<{ table: [] }>()
const CM = 72 / 2.54
const box = { table: useTemplateRef('tableBox'), space: useTemplateRef('spaceBox'), sign: useTemplateRef('signBox') }

/* A table */
const size = reactive({ rows: 3, columns: 3 })
function addTable() {
  box.table.value!.close()
  const table: Node = { type: 'table', content: Array.from({ length: size.rows }, () => ({ type: 'tableRow', content: Array.from({ length: size.columns }, () => ({ type: 'tableCell', content: [{ type: 'paragraph', attrs: { ppr: '<w:spacing w:before="40" w:after="40"/>' } }] })) })) }
  run(props.editor!, (s, tr) => insertBlocks(s, tr, [table], true))
  emit('table')
}

/* Space: points between lines and paragraphs, centimetres for indents, as in Word */
const SPACE = [['line', 'lineSpacing', 1, .5, 10], ['before', 'before', 1, 0, 500], ['after', 'after', 1, 0, 500], ['left', 'indentLeft', CM, 0, 15], ['right', 'indentRight', CM, 0, 15], ['first', 'indentFirst', CM, -15, 15]] as const
type Field = typeof SPACE[number][0]
const space = ref<Record<Field, number | ''>>({ line: '', before: '', after: '', left: '', right: '', first: '' })
let was = { ...space.value }
/** Only what the person changed is written, so what comes from the style keeps following it. */
function saveSpace() {
  box.space.value!.close()
  const out: Space = {}
  for (const [k, , unit] of SPACE) { const v = space.value[k]; if (v !== was[k]) out[k] = v === '' ? null : v * unit }
  if (Object.keys(out).length) run(props.editor!, (s, tr) => setRoom(s, tr, out))
}

/* Places to sign */
const people = reactive([{ name: '', document: '' }, { name: '', document: '' }])
const two = ref(true)
const witnesses = ref(false)
function addSignatures() {
  box.sign.value!.close()
  const { width, left, right } = props.look.page, room = (width - left - right) * 4 / 3
  const s = t.value.sign
  const lines = (p: { name: string; document: string }) => [p.name.trim() || `[${s.name}]`, p.document.trim() || `[${s.document}]`]
  const blocks = [signatures(people.slice(0, two.value ? 2 : 1).map(lines), room)]
  if (witnesses.value) blocks.push({ type: 'paragraph', attrs: { ppr: '<w:keepNext/><w:spacing w:before="480"/>' }, content: [{ type: 'text', text: `${s.witnesses}:` }] }, signatures([0, 1].map(() => lines({ name: '', document: '' })), room))
  run(props.editor!, (st, tr) => insertBlocks(st, tr, blocks))
}

defineExpose({
  table: () => box.table.value!.showModal(),
  sign: () => box.sign.value!.showModal(),
  space: () => {
    const now = roomAt(props.editor!.state, props.look)
    for (const [k, , unit] of SPACE) space.value[k] = now[k] === undefined ? (k === 'line' ? '' : 0) : Math.round(now[k] / unit * 100) / 100
    was = { ...space.value }
    box.space.value!.showModal()
  },
})
</script>

<template>
  <dialog ref="tableBox" aria-labelledby="table-title">
    <header><h2 id="table-title" class="rule">{{ t.tools.table }}</h2></header>
    <form class="body" @submit.prevent="addTable">
      <div class="pair">
        <label>{{ t.size.rows }}<input v-model.number="size.rows" class="field" type="number" min="1" max="100" required autofocus></label>
        <label>{{ t.size.columns }}<input v-model.number="size.columns" class="field" type="number" min="1" max="20" required></label>
      </div>
      <div class="choices"><button type="button" class="btn" @click="box.table.value!.close()">{{ t.cancel }}</button><button class="btn primary">{{ t.size.insert }}</button></div>
    </form>
  </dialog>
  <dialog ref="spaceBox" aria-labelledby="space-title">
    <header><h2 id="space-title" class="rule">{{ t.space.title }}</h2></header>
    <form class="body" @submit.prevent="saveSpace">
      <div class="pair">
        <label v-for="[k, name, , min, max] in SPACE" :key="k">{{ t.space[name] }}<input v-model.number="space[k]" class="field" type="number" :min :max step="any"></label>
      </div>
      <div class="choices"><button type="button" class="btn" @click="box.space.value!.close()">{{ t.cancel }}</button><button class="btn primary">{{ t.space.apply }}</button></div>
    </form>
  </dialog>
  <dialog ref="signBox" aria-labelledby="sign-title">
    <header><h2 id="sign-title" class="rule">{{ t.tools.signatures }}</h2></header>
    <form class="body" @submit.prevent="addSignatures">
      <p class="hint">{{ t.sign.hint }}</p>
      <template v-for="(p, i) in people" :key="i">
        <div v-if="!i || two" class="pair">
          <label>{{ t.sign.name }} {{ i + 1 }}<input v-model="p.name" class="field" autocomplete="off" maxlength="200"></label>
          <label>{{ t.sign.document }} {{ i + 1 }}<input v-model="p.document" class="field" autocomplete="off" maxlength="200"></label>
        </div>
      </template>
      <div class="toggles">
        <button type="button" class="btn toggle" :aria-pressed="two" @click="two = !two">{{ t.sign.two }}</button>
        <button type="button" class="btn toggle" :aria-pressed="witnesses" @click="witnesses = !witnesses">{{ t.sign.witnesses }}</button>
      </div>
      <div class="choices"><button type="button" class="btn" @click="box.sign.value!.close()">{{ t.cancel }}</button><button class="btn primary">{{ t.size.insert }}</button></div>
    </form>
  </dialog>
</template>

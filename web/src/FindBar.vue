<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { findKey } from './editing.ts'
import { t } from './lang.ts'

const props = defineProps<{ editors: Editor[]; tick: number; locked: boolean; first: string }>()
const emit = defineEmits<{ close: [] }>()
const query = ref(props.first)
const words = ref('')
const at = ref(0)
const box = useTemplateRef('box')

/** All matches, in the order of the page. */
const hits = computed(() => { void props.tick; return props.editors.flatMap(e => (findKey.getState(e.state)?.hits ?? []).map((range, i) => ({ e, range, i }))) })
const current = computed(() => hits.value[Math.min(at.value, hits.value.length - 1)])
const tell = (e: Editor, meta: object) => e.view.dispatch(e.state.tr.setMeta(findKey, meta))

function show() {
  for (const e of props.editors) tell(e, { query: query.value, at: current.value?.e === e ? current.value.i : -1 })
  void nextTick(() => document.querySelector('.hit.on')?.scrollIntoView({ block: 'center' }))
}
watch(query, async () => { at.value = 0; for (const e of props.editors) tell(e, { query: query.value }); await nextTick(); show() })
watch(() => props.editors, show)
function go(by: number) { const n = hits.value.length; if (n) { at.value = (Math.min(at.value, n - 1) + by + n) % n; show() } }
async function replace() {
  const h = current.value
  if (!h) return
  h.e.view.dispatch(h.e.state.tr.insertText(words.value, ...h.range))
  // The new words can match too, and the search goes on after them.
  await nextTick()
  const next = hits.value.findIndex(x => props.editors.indexOf(x.e) > props.editors.indexOf(h.e) || (x.e === h.e && x.range[0] >= h.range[0] + words.value.length))
  at.value = Math.max(0, next)
  show()
}
function replaceAll() {
  for (const e of props.editors) {
    const list = findKey.getState(e.state)!.hits
    if (!list.length) continue
    const tr = e.state.tr
    for (const [a, b] of [...list].reverse()) tr.insertText(words.value, a, b)
    e.view.dispatch(tr)
  }
}
function focus(first?: string) { if (first) query.value = first; box.value!.focus(); box.value!.select() }
defineExpose({ focus })
onMounted(() => { focus(); show() })
onUnmounted(() => { for (const e of props.editors) if (!e.isDestroyed) tell(e, { query: '', at: -1 }) })
</script>

<template>
  <form class="findbar" role="search" @submit.prevent="go(1)" @keydown.esc.stop="emit('close')">
    <input ref="box" v-model="query" class="field" :aria-label="t.find" :placeholder="t.find" @keydown.shift.enter.prevent="go(-1)">
    <span class="count" role="status">{{ !query ? '' : hits.length ? t.matches((Math.min(at, hits.length - 1) + 1).toLocaleString(t.locale), hits.length.toLocaleString(t.locale)) : t.noMatch }}</span>
    <button class="btn quiet" :disabled="!hits.length">{{ t.next }}</button>
    <input v-model="words" class="field" :aria-label="t.replaceWith" :placeholder="t.replaceWith" :disabled="locked" @keydown.enter.prevent="replace">
    <button type="button" class="btn quiet" :disabled="!hits.length || locked" @click="replace">{{ t.replace }}</button>
    <button type="button" class="btn quiet" :disabled="!hits.length || locked" @click="replaceAll">{{ t.replaceAll }}</button>
    <button type="button" class="btn quiet" @click="emit('close')">{{ t.close }}</button>
  </form>
</template>

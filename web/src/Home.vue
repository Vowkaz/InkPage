<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'
import type { DocInfo } from '../../shared/types.ts'
import { api } from './api.ts'
import { t, when } from './lang.ts'
import LoginNotice from './LoginNotice.vue'
import PixelScape from './PixelScape.vue'
import { account, team } from './session.ts'

const docs = ref<DocInfo[] | null>(null)
const error = ref('')
const busy = ref(false)
const dropping = ref(false)
const doomed = ref<DocInfo | null>(null)
const picker = useTemplateRef('picker')
const confirm = useTemplateRef('confirm')

async function attempt(fn: () => Promise<void>) {
  error.value = ''
  busy.value = true
  try { await fn() } catch (e) { error.value = (e as Error).message } finally { busy.value = false }
}
const load = () => attempt(async () => { docs.value = await api<DocInfo[]>('GET', '/docs') })
const go = (id: number) => { location.hash = `doc-${id}` }
const create = () => attempt(async () => go((await api<{ id: number }>('POST', '/docs', { name: t.value.untitled })).id))
const open = (file?: File | null) => file && attempt(async () => {
  const form = new FormData()
  form.append('file', file)
  go((await api<{ id: number }>('POST', '/import', form)).id)
})
function pick(e: Event) {
  const input = e.target as HTMLInputElement
  open(input.files?.[0])
  input.value = ''
}
function drop(e: DragEvent) { dropping.value = false; open(e.dataTransfer?.files[0]) }
function askDelete(d: DocInfo) { doomed.value = d; confirm.value!.showModal() }
async function remove() {
  confirm.value!.close()
  await attempt(async () => { await api('DELETE', `/docs/${doomed.value!.id}`); docs.value = await api<DocInfo[]>('GET', '/docs') })
}
onMounted(() => { document.title = 'InkPage'; void load() })
</script>

<template>
  <main class="home" :class="{ dropping }" @dragover.prevent="dropping = true" @dragleave.self="dropping = false" @drop.prevent="drop">
    <h1 class="sr">InkPage</h1>
    <PixelScape />
    <div class="desk">
      <div class="intro">
        <p>{{ t.pitch }}</p>
        <div class="actions">
          <button class="btn primary" :disabled="busy" @click="create">{{ t.create }}</button>
          <button class="btn" :disabled="busy" @click="picker!.click()">{{ t.open }}</button>
          <input ref="picker" type="file" accept=".docx" hidden @change="pick">
        </div>
      </div>
      <LoginNotice />
      <p v-if="error" class="notice" role="alert">{{ error }}</p>
      <h2 v-if="docs" class="rule">{{ t.docs }}</h2>
      <ul v-if="docs?.length" class="doclist">
        <li v-for="d in docs" :key="d.id">
          <a :href="`#doc-${d.id}`">{{ d.name }}</a>
          <span class="dots" aria-hidden="true">{{ '.'.repeat(200) }}</span>
          <time>{{ when(d.updatedAt) }}</time>
          <button v-if="!team || account?.admin" class="btn quiet" :aria-label="t.deleteOf(d.name)" @click="askDelete(d)">{{ t.delete }}</button>
        </li>
      </ul>
      <p v-else-if="docs">{{ t.none }}</p>
    </div>
    <dialog ref="confirm" aria-labelledby="del-title">
      <header><h2 id="del-title" class="rule">{{ t.deleteTitle }}</h2></header>
      <div class="body">
        <p>{{ t.deleteBody(doomed?.name ?? '') }}</p>
        <div class="choices"><button class="btn" @click="confirm!.close()">{{ t.keep }}</button><button class="btn danger" @click="remove">{{ t.deleteYes }}</button></div>
      </div>
    </dialog>
  </main>
</template>

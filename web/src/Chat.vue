<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { DocState, Message, Revision } from '../../shared/types.ts'
import { phases as scenes } from './art.ts'
import AsciiScene from './AsciiScene.vue'
import { edges, useFloat } from './float.ts'
import { fromServer, t } from './lang.ts'
import LoginNotice from './LoginNotice.vue'
import PixelSprite from './PixelSprite.vue'

const props = defineProps<{ state: DocState; /** How much is selected, in words. */ selection: string; /** Whether there is nothing written yet. */ blank: boolean; pending: boolean; open: boolean; /** Can only read the document. */ readonly: boolean }>()
const emit = defineEmits<{ send: [text: string, model: string, withSelection: boolean, web: boolean]; stop: []; show: [revision: Revision]; revert: [number] }>()

const text = defineModel<string>('text', { required: true })
const saved = (() => { try { return localStorage.getItem('model') } catch { return null } })()
const model = ref(['sonnet', 'opus', 'haiku'].includes(saved ?? '') ? saved! : 'sonnet')
watch(model, m => { try { localStorage.setItem('model', m) } catch { /* only a convenience */ } })
const withSelection = ref(true)
/** Off on every visit: a search sends questions out of this computer. */
const web = ref(false)
watch(() => props.selection, () => { withSelection.value = true })

interface Turn { key: number; asked?: Message; answer?: Message; revision?: Revision }
const turns = computed(() => {
  const byId = new Map(props.state.revisions.map(r => [r.id, r]))
  const out: Turn[] = []
  for (const m of props.state.messages) {
    const last = out.at(-1)
    if (m.role === 'user') out.push({ key: m.id, asked: m })
    else {
      const revision = m.revisionId ? byId.get(m.revisionId) : undefined
      const done = { answer: m, revision }
      if (last && !last.answer) Object.assign(last, done)
      else out.push({ key: m.id, ...done })
    }
  }
  return out
})
const lastRevision = computed(() => props.state.revisions.at(-1)?.id)
/** The last answer, when it failed because Claude Code is signed out. */
const refused = computed(() => { const a = turns.value.at(-1)?.answer; return a?.status === 'error' && a.text.includes('Claude Code is signed out.') ? a.id : undefined })
/** The request that is running was made here, and not by someone else. */
const mine = computed(() => !!props.state.turn && !props.state.turn.other)
const isLive = (t: Turn) => mine.value && t === turns.value.at(-1)

/** Steps done out of the ones a request goes through. A correction writes and runs again. */
const bars = { searching: 1, writing: 2, running: 4, checking: 6, fixing: 2 }
const bar = (n: number) => `[${'#'.repeat(n)}${'.'.repeat(8 - n)}]`
const box = useTemplateRef('box')
const talk = useTemplateRef('talk')
function send() {
  if (!text.value.trim() || props.state.turn || props.pending) return
  emit('send', text.value.trim(), model.value, withSelection.value, web.value)
}
function enter(e: KeyboardEvent) { if (!e.shiftKey && !e.isComposing) { e.preventDefault(); send() } }
function example(s: string) { text.value = s; box.value?.focus() }

const panel = useTemplateRef('panel')
const { at, floating, folded, frame, down, drag, drop, nudge, toggle, hold, stretchTo, release, grow, resetSize } = useFloat(panel)
/** An answer that arrived while the window was folded. */
const news = ref(false)
watch(mine, (on, was) => { news.value = was && !on && folded.value })
watch(folded, async on => {
  if (on) return
  news.value = false
  await nextTick()
  if (pinned && talk.value) talk.value.scrollTop = talk.value.scrollHeight
})

let pinned = true
const onScroll = () => { if (folded.value) return; const el = talk.value!; pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }
watch(() => [props.state.messages.length, props.state.turn?.phase], async (now, old) => {
  if (now[0] !== old?.[0]) pinned = true
  await nextTick()
  if (pinned && talk.value) talk.value.scrollTop = talk.value.scrollHeight
}, { immediate: true })
</script>

<template>
  <aside ref="panel" class="chat" :class="{ folded, docked: floating && !folded && !at }" :style="frame" :aria-label="t.chatLabel">
    <header>
      <h2 class="rule" @pointerdown="down" @pointermove="drag" @pointerup="drop" @pointercancel="drop">
        <button v-if="floating" type="button" class="grip" :title="t.move" @keydown="nudge">{{ t.chat }}</button><template v-else>{{ t.chat }}</template>
        <span v-if="folded" role="status">{{ mine ? t.working : news ? t.finished : '' }}</span>
      </h2>
      <button v-if="floating" type="button" class="btn quiet" :aria-expanded="!folded" @click="toggle">{{ folded ? t.expand : t.minimize }}</button>
    </header>
    <div ref="talk" class="talk" @scroll.passive="onScroll">
      <section v-for="x in turns" :key="x.key" class="request">
        <p v-if="x.asked" class="asked">{{ x.asked.text }}</p>
        <div v-if="isLive(x)" class="working">
          <AsciiScene :scene="scenes[state.turn!.phase]" :size="5" />
          <p><span class="bar" aria-hidden="true">{{ bar(bars[state.turn!.phase]) }}</span> <span role="status">{{ t.phases[state.turn!.phase] }}</span></p>
        </div>
        <template v-else-if="x.answer">
          <p class="answer" :class="{ failed: x.answer.status === 'error' }"><PixelSprite v-if="x.revision" name="check" :size="2" /><PixelSprite v-else-if="x.answer.status === 'error'" name="cross" :size="2" />{{ fromServer(x.answer.text) }}</p>
          <ul v-if="x.answer.steps.length" class="steps"><li v-for="(s, i) in x.answer.steps" :key="i">{{ fromServer(s) }}</li></ul>
          <template v-for="(f, i) in x.answer.web" :key="i"><p v-if="f.note" class="caveat">{{ fromServer(f.note) }}</p></template>
          <div v-if="x.revision" class="result">
            <button class="mark" @click="emit('show', x.revision)">{{ t.changed(x.revision.changes.length.toLocaleString(t.locale), x.revision.changes.length === 1) }}</button>
            <button class="btn quiet" :disabled="!!state.turn || pending || readonly" @click="emit('revert', x.revision.id)">{{ x.revision.id === lastRevision ? t.undo : t.back }}</button>
          </div>
          <details v-if="x.answer.web" class="script">
            <summary>{{ t.sources }}</summary>
            <ul class="sources">
              <li v-for="(f, i) in x.answer.web" :key="i">
                {{ f.question }}
                <ul v-if="f.sources.length" class="steps"><li v-for="s in f.sources" :key="s.url"><a :href="s.url" target="_blank" rel="noopener noreferrer">{{ s.title || s.url }}</a></li></ul>
              </li>
            </ul>
          </details>
          <details v-if="x.answer.script" class="script"><summary>{{ t.script }}</summary><pre tabindex="0">{{ x.answer.script }}</pre></details>
        </template>
      </section>
      <LoginNotice v-if="!readonly" :refused />
      <div v-if="!turns.length && !readonly" class="examples">
        <PixelSprite name="idle" :size="6" />
        <p>{{ blank ? t.examplesBlank : t.examplesText }}</p>
        <button v-for="s in blank ? t.ideasBlank : t.ideasText" :key="s" @click="example(s)">{{ s }}</button>
      </div>
    </div>
    <div class="foot">
      <p v-if="readonly" class="hint">{{ t.readOnly }}</p>
      <p v-else-if="state.turn?.other" class="hint" role="status">{{ t.busyElsewhere }}</p>
      <form v-if="!readonly" class="composer box" @submit.prevent="send">
        <div v-if="selection && withSelection" class="refs"><button type="button" class="ref btn-ref" :title="t.selectionHint" @click="withSelection = false">[{{ t.selection(selection) }}] <span aria-hidden="true">×</span></button></div>
        <div class="ask"><textarea ref="box" v-model="text" :aria-label="t.request" :placeholder="t.placeholder" @keydown.enter="enter" /></div>
        <div class="row">
          <select v-model="model" class="pick" :aria-label="t.model"><option value="sonnet">Sonnet</option><option value="opus">Opus</option><option value="haiku">Haiku</option></select>
          <button type="button" class="btn quiet toggle" :aria-pressed="web" :title="t.webHint" @click="web = !web">{{ t.web }}</button>
          <button v-if="mine || (state.turn && state.role === 'owner')" type="button" class="btn" @click="emit('stop')">{{ t.stop }}</button>
          <button v-else class="btn primary" :disabled="!text.trim() || !!state.turn || pending">{{ t.send }}</button>
        </div>
      </form>
    </div>
    <template v-if="floating && !folded">
      <component :is="edge === 'nw' ? 'button' : 'div'" v-for="edge in edges" :key="edge" class="edge" :class="edge" v-bind="edge === 'nw' ? { type: 'button', 'aria-label': t.resize } : { 'aria-hidden': true }" :title="t.resize"
        @pointerdown="hold($event, edge)" @pointermove="stretchTo" @pointerup="release" @pointercancel="release" @dblclick="resetSize" @keydown="edge === 'nw' && grow($event)" />
    </template>
  </aside>
</template>

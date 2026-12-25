<script setup lang="ts">
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import type { Editor as Tiptap } from '@tiptap/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { cssText } from '../../shared/look.ts'
import { pageField } from '../../shared/pieces.ts'
import { newId, PARTS } from '../../shared/text.ts'
import type { Change, DocContent, DocState, Node, Part, Revision, ServerEvent, Snapshot } from '../../shared/types.ts'
import { api, ApiError, download } from './api.ts'
import Chat from './Chat.vue'
import ContextMenu from './ContextMenu.vue'
import { address, countWords, run, selected } from './editing.ts'
import Dialogs from './Dialogs.vue'
import Editor from './Editor.vue'
import FindBar from './FindBar.vue'
import LangButton from './LangButton.vue'
import { keysOf } from './keys.ts'
import { fromServer, t, when } from './lang.ts'
import { prepare } from './picture.ts'
import PixelSprite from './PixelSprite.vue'
import { dark } from './theme.ts'
import ThemeButton from './ThemeButton.vue'
import Toolbar from './Toolbar.vue'

const props = defineProps<{ id: number }>()
const state = ref<DocState | null>(null)
const content = shallowRef<DocContent | null>(null)
const failed = ref(false)
/** Goes up when the document comes from the server again, and the editors start over with it. */
const epoch = ref(0)
const changes = shallowRef<Change[]>([])
const draft = ref('')
const dropping = ref(false)
const pending = ref(false)
const error = ref('')
const lost = ref(false)
/** On a narrow screen only one of the two shows at a time. */
const pane = ref<'page' | 'chat'>('page')
const news = ref(false)
const history = useTemplateRef('history')
const toolbar = useTemplateRef('toolbar')
const dialogs = useTemplateRef('dialogs')
const linkBox = useTemplateRef('linkBox')
const picker = useTemplateRef('picker')
const scroller = useTemplateRef('scroller')
const findBar = useTemplateRef('findBar')

/* The editors: the page, and its header and footer when there are any */

const parts: Record<Part, { editor?: Tiptap } | null> = { body: null, header: null, footer: null }
const setPart = (p: Part) => (el: unknown) => { parts[p] = el as { editor?: Tiptap } | null }
const active = ref<Part>('body')
/** Whether the person has been in the text, or the cursor means nothing. */
const been = ref(false)
const tick = ref(0)
const editor = computed(() => { void tick.value; void epoch.value; return parts[active.value]?.editor ?? parts.body?.editor })
const editors = computed(() => { void tick.value; void epoch.value; return (['header', 'body', 'footer'] as Part[]).flatMap(p => parts[p]?.editor ?? []) })
/** The same list while the editors are the same, so that who watches it is not called at every key. */
const stable = shallowRef<Tiptap[]>([])
watch(editors, now => { if (now.length !== stable.value.length || now.some((e, i) => e !== stable.value[i])) stable.value = now })
const shown = ref<Record<'header' | 'footer', Node | null>>({ header: null, footer: null })
async function open(p: 'header' | 'footer') { shown.value[p] = { type: 'doc', content: [{ type: 'paragraph', attrs: { id: newId() } }] }; await nextTick(); parts[p]!.editor!.commands.focus() }

const busy = computed(() => !!state.value?.turn || pending.value)
const last = computed(() => state.value?.revisions.at(-1))
const versions = computed(() => [...(state.value?.revisions ?? [])].reverse())
const selection = computed(() => { void tick.value; return editor.value ? selected(editor.value.state) : { blocks: [], text: '' } })
const words = computed(() => { const n = countWords(selection.value.text); return n ? t.value.words(n.toLocaleString(t.value.locale), n === 1) : '' })
const total = ref(0)
const blank = ref(false)
let counting: ReturnType<typeof setTimeout> | undefined
watch(tick, () => { counting ??= setTimeout(() => { counting = undefined; const d = parts.body?.editor?.state.doc; if (d) { total.value = countWords(d.textBetween(0, d.content.size, ' ')); blank.value = !total.value } }, 300) })

/* Saving */

const me = newId()
const saving = ref(false)
/** What was written here and is not on the server yet. */
const dirty = ref(false)
const conflict = ref(false)
let version = 0
/** The last revision there was when this content came, for undoing past the start of the editor. */
let base: Revision | undefined
let edits = 0
let timer: ReturnType<typeof setTimeout> | undefined
let waiting = 0
let current: Promise<boolean> | null = null

function changed() {
  edits++
  dirty.value = true
  waiting ||= Date.now()
  clearTimeout(timer)
  // A pause saves, and so does writing for long without one.
  timer = setTimeout(() => void save(), Math.max(0, Math.min(700, waiting + 5000 - Date.now())))
}
/** Saves what is not saved. False when something is still only here. */
async function save(): Promise<boolean> {
  if (current) { await current; return dirty.value ? save() : true }
  if (!dirty.value) return true
  if (conflict.value || !content.value) return false
  if (state.value?.turn && !left) { later(1500); return false }
  current = put().finally(() => { current = null; saving.value = false })
  return current
}
const later = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void save(), ms) }
const written = () => Object.fromEntries(PARTS.map(p => [p, parts[p]?.editor?.getJSON() ?? content.value![p]])) as unknown as Snapshot
/** What was not saved when the person left this page. The editors are gone by the time it is sent. */
let left: Snapshot | null = null
async function put(): Promise<boolean> {
  clearTimeout(timer)
  waiting = 0
  saving.value = true
  const upTo = edits
  const out = left ?? written()
  try {
    version = (await api<{ version: number }>('PUT', `/docs/${props.id}/content`, { version, by: me, ...out })).version
    if (edits === upTo) dirty.value = false; else later(700)
    return edits === upTo
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status && e.status !== 409)) { error.value = (e as Error).message; return false }
    later(2500)
    if (e.status) {
      const now = await api<DocContent>('GET', `/docs/${props.id}/content`).catch(() => null)
      // Claude is at work, or the answer to a save of ours was lost on the way.
      if (now && now.version !== version) { if (state.value?.by === me && !left) version = now.version; else conflict.value = true }
    }
    return false
  }
}
let loading = 0
async function load() {
  const mine = ++loading
  try {
    const got = await api<DocContent>('GET', `/docs/${props.id}/content`)
    if (mine !== loading) return
    // Something was typed meanwhile, on what is now old.
    if (dirty.value && content.value && !conflict.value) { conflict.value = true; return }
    const top = scroller.value?.scrollTop ?? 0
    const focused = editor.value?.isFocused ? editor.value.state.selection.from : null
    clearTimeout(timer)
    content.value = got
    shown.value = { header: got.header, footer: got.footer }
    version = got.version
    base = last.value
    changes.value = base?.kind === 'claude' ? base.changes : []
    dirty.value = conflict.value = failed.value = false
    waiting = 0
    if (focused === null) been.value = false
    epoch.value++
    await nextTick()
    tick.value++
    if (scroller.value) scroller.value.scrollTop = top
    const e = editor.value
    if (e && focused !== null && !state.value?.turn) e.commands.focus(Math.min(focused, e.state.doc.content.size), { scrollIntoView: false })
  } catch (e) { if (content.value) error.value = (e as Error).message; else failed.value = true }
}
/** Brings what somebody else wrote: Claude, an undo, another window. */
function sync() {
  const s = state.value!
  if (s.version === version || s.by === me || current) return
  if (dirty.value && content.value) conflict.value = true
  else void load()
}
const status = computed(() => (saving.value ? t.value.saving : dirty.value ? t.value.unsaved : t.value.saved))

/* The server */

let source: EventSource
onMounted(() => {
  source = new EventSource(`/api/docs/${props.id}/events`)
  source.onmessage = m => {
    lost.value = false
    const e = JSON.parse(m.data) as ServerEvent
    if (e.type === 'phase') { if (state.value?.turn) state.value.turn.phase = e.phase; return }
    state.value = e.state
    if (current) void current.then(sync); else sync()
  }
  source.onerror = () => { lost.value = true }
  addEventListener('beforeunload', leaving)
  addEventListener('visibilitychange', hidden)
  addEventListener('keydown', keys)
})
onBeforeUnmount(() => {
  if (dirty.value && content.value) left = written()
  void save()
  source.close()
  clearTimeout(counting)
  removeEventListener('beforeunload', leaving)
  removeEventListener('visibilitychange', hidden)
  removeEventListener('keydown', keys)
})
function leaving(e: BeforeUnloadEvent) { if (dirty.value) { e.preventDefault(); void save() } }
function hidden() { if (document.hidden) void save() }
function keys(e: KeyboardEvent) {
  if (e.key === 'F10' && e.altKey && pane.value === 'page' && !document.querySelector('dialog[open]')) { e.preventDefault(); toolbar.value?.focus(); return }
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return
  if (e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
  if (e.key.toLowerCase() === 'f' && pane.value === 'page') { e.preventDefault(); find() }
}

watch(() => !!state.value?.turn, (on, was) => { news.value = was && !on && pane.value === 'page' })
watch(pane, () => { news.value = false })
watch(() => state.value?.name, n => { if (n) document.title = `${n} - InkPage` })

async function attempt(fn: () => Promise<unknown>) {
  error.value = ''
  pending.value = true
  try { await fn(); return true } catch (e) { error.value = (e as Error).message; return false } finally { pending.value = false }
}
async function send(text: string, model: string, withSelection: boolean, web: boolean) {
  const at = withSelection && been.value && selection.value.blocks.length ? { selection: selection.value } : {}
  if (await attempt(async () => { if (!await save()) throw new Error(conflict.value ? t.value.conflict : t.value.unsaved); await api('POST', `/docs/${props.id}/messages`, { text, model, web, ...at }) })) draft.value = ''
}
const stop = () => attempt(() => api('POST', `/docs/${props.id}/cancel`, {}))
const revert = (revision: number) => attempt(async () => { if (!await save()) throw new Error(conflict.value ? t.value.conflict : t.value.unsaved); await api('POST', `/docs/${props.id}/revert`, { revision }) })
async function rename(e: Event) {
  const input = e.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name === state.value!.name || !(await attempt(() => api('PATCH', `/docs/${props.id}`, { name })))) input.value = state.value!.name
}

/* Undoing: first what was typed here, then the versions */

const typed = (depth: typeof undoDepth) => { const e = editor.value; return e && depth(e.state) ? e : editors.value.find(x => depth(x.state)) }
const before = computed(() => { void tick.value; return { undo: !!typed(undoDepth), redo: !!typed(redoDepth) } })
const redoes = computed(() => { void epoch.value; return !before.value.undo && base?.kind === 'undo' })
const canUndo = computed(() => { void epoch.value; return !busy.value && (before.value.undo || (!!base && !redoes.value && base.id !== state.value?.revisions[0]?.id)) })
const canRedo = computed(() => !busy.value && (before.value.redo || redoes.value))
function undo() {
  if (busy.value) return
  const e = typed(undoDepth)
  if (e) e.commands.undo()
  else if (canUndo.value) void revert(base!.id)
}
function redo() {
  if (busy.value) return
  const e = typed(redoDepth)
  if (e) e.commands.redo()
  else if (redoes.value) void revert(base!.id)
}
async function goBack(r: Revision) { history.value!.close(); await revert(r.id) }

/* What the toolbar asks for */

const href = ref('')
const badLink = ref(false)
const linked = ref(false)
function askLink() {
  if (!editor.value || busy.value) return
  linked.value = editor.value.isActive('link')
  href.value = editor.value.getAttributes('link').href ?? ''
  badLink.value = false
  linkBox.value!.showModal()
}
function saveLink() {
  const to = address(href.value)
  badLink.value = !to
  if (!to) return
  linkBox.value!.close()
  const e = editor.value!
  if (e.state.selection.empty && !linked.value) e.chain().focus().insertContent({ type: 'text', text: href.value.trim(), marks: [{ type: 'link', attrs: { href: to } }] }).run()
  else e.chain().focus().extendMarkRange('link').setLink({ href: to }).run()
}
function dropLink() { linkBox.value!.close(); editor.value!.chain().focus().extendMarkRange('link').unsetLink().run() }

/** Goes where the cursor is, or in a line of its own when the person is in another part. */
async function pageNumber(p: Part) {
  if (busy.value) return
  const here = active.value === p && !!shown.value[p as 'header']
  if (!shown.value[p as 'header']) await open(p as 'header')
  const e = parts[p]!.editor!, end = e.state.doc.lastChild!
  const line = t.value.pageOf.split(/(#)/).filter(Boolean).map((s, i, all) => (s !== '#' ? { type: 'text', text: s } : pageField(all.indexOf('#') === i ? 'page' : 'pages')))
  const alone = end.type.name === 'paragraph' && !end.content.size
  if (here && !alone) { e.chain().focus().insertContent(line).run(); return }
  run(e, (s, tr) => {
    const made = s.schema.nodeFromJSON({ type: 'paragraph', attrs: { ...(alone ? end.attrs : { id: newId() }), align: 'center' }, content: line })
    tr.replaceWith(s.doc.content.size - (alone ? end.nodeSize : 0), s.doc.content.size, made)
  })
}

const showFind = ref(false)
const wanted = ref('')
function find() {
  const line = selection.value.text
  wanted.value = line.includes('\n') ? '' : line
  if (showFind.value) findBar.value?.focus(wanted.value); else showFind.value = true
}
function endFind() { showFind.value = false; editor.value?.commands.focus() }

const images = (files: File[], pos?: number) => busy.value ? undefined : attempt(async () => {
  const e = editor.value!
  const { width, left, right } = content.value!.look.page
  // All of them go to the same place, so the last one goes first.
  for (const f of pos === undefined ? files : [...files].reverse()) {
    let ready
    try { ready = await prepare(f, (width - left - right) * 4 / 3) } catch { throw new Error(t.value.badImage) }
    const form = new FormData()
    form.append('file', ready.file, f.name || 'image')
    const { media } = await api<{ media: string }>('POST', `/docs/${props.id}/media`, form)
    const node = { type: 'image', attrs: { media, width: ready.width, height: ready.height, alt: '' } }
    if (pos === undefined) e.chain().focus().insertContent(node).run(); else e.chain().focus().insertContentAt(pos, node).run()
  }
})

/* The menu of the right button */

const menuAt = ref<{ x: number; y: number } | null>(null)
watch([busy, epoch, pane], () => { menuAt.value = null })
/** The browser may ask the person first, and some never let a page read what was copied. */
async function paste() {
  const e = editor.value!
  try {
    e.view.focus()
    const items = await navigator.clipboard.read()
    if (e.isDestroyed || busy.value) return
    const as = async (type: string) => { const i = items.find(x => x.types.includes(type)); return i && (await i.getType(type)).text() }
    const html = await as('text/html'), plain = html ? '' : await as('text/plain')
    if (html) e.view.pasteHTML(html)
    else if (plain) e.view.pasteText(plain)
    else {
      const files = await Promise.all(items.flatMap(i => i.types.filter(k => k.startsWith('image/')).map(async k => new File([await i.getType(k)], 'image', { type: k }))))
      if (files.length) await images(files)
    }
  } catch { error.value = t.value.menu.noPaste(keysOf('paste')) }
}
function pick(e: Event) { const input = e.target as HTMLInputElement; void images([...(input.files ?? [])]); input.value = '' }
const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
function over(e: DragEvent) { if (hasFiles(e)) { e.preventDefault(); dropping.value = true } }
function drop(e: DragEvent) {
  dropping.value = false
  if (e.defaultPrevented || !hasFiles(e)) return
  e.preventDefault()
  const files = [...e.dataTransfer!.files]
  if (files.every(f => f.type.startsWith('image/'))) void images(files); else error.value = t.value.onlyFiles
}

/* Export */

const pdf = ref<boolean | null>(null)
async function menu(e: Event) { if ((e.currentTarget as HTMLDetailsElement).open && pdf.value === null) pdf.value = (await api<{ available: boolean }>('GET', '/pdf').catch(() => null))?.available ?? null }
const closeMenu = (e: Event) => { (e.currentTarget as HTMLElement).closest('details')!.open = false }
const save_as = (e: Event, format: 'docx' | 'pdf') => { closeMenu(e); return attempt(async () => { if (!state.value!.turn && !await save()) throw new Error(conflict.value ? t.value.conflict : t.value.unsaved); await download(`/docs/${props.id}/export?format=${format}`, `${state.value!.name}.${format}`) }) }

/* The page */

async function show(r: Revision) {
  changes.value = [...r.changes]
  pane.value = 'page'
  await nextTick()
  document.querySelector('.paper :is(.new, .gone, .touched)')?.scrollIntoView({ block: 'center' })
}
const used = computed(() => {
  const out = new Set<string>()
  const visit = (n: Node | null) => { if (n?.type === 'paragraph' && n.attrs?.style) out.add(n.attrs.style); n?.content?.forEach(visit) }
  if (content.value) PARTS.forEach(p => visit(content.value![p]))
  return [...out]
})
/** The styles of the file, as rules for this page only. */
const sheet = computed(() => {
  const look = content.value?.look
  if (!look) return ''
  const rules = look.styles.map(s => {
    const at = `[data-${s.kind === 'paragraph' ? 's' : 'run'}=${JSON.stringify(s.id)}]`
    const night = [s.css.color && 'color:var(--dark-color)', s.css.fill && 'background-color:var(--dark-fill)'].filter(Boolean).join(';')
    return `.paper ${at}{${cssText(s.css)}}${night && `.paper.dark ${at}{${night}}`}`
  })
  // Space belongs to each paragraph, and a table with a style of its own usually takes it away.
  const { before, after, ...base } = look.base
  const room = `:where(.paper .tiptap) :where(p,h1,h2,h3,h4,h5,h6){${cssText({ before, after })}}\n:where(.paper table[data-tpr*=tblStyle]) :where(p,h1,h2,h3,h4,h5,h6){margin-block:0}`
  return [`.paper .tiptap{${cssText(base)}}`, room, ...rules].join('\n').replaceAll('<', '\\3c ')
})
const size = computed(() => { const p = content.value!.look.page; return { '--w': `${p.width}pt`, '--h': `${p.height}pt`, '--top': `${p.top}pt`, '--right': `${p.right}pt`, '--bottom': `${p.bottom}pt`, '--left': `${p.left}pt` } })
const label = (p: Part) => (p === 'body' ? t.value.page : t.value[p])
</script>

<template>
  <div v-if="state && content" class="shell doc" :class="{ dropping }" :data-pane="pane" @dragover="over" @dragleave.self="dropping = false" @drop="drop">
    <header class="topbar">
      <a class="btn quiet plain" href="#"><PixelSprite name="mark" :size="2" /> <span class="wide">{{ t.docs }}</span></a>
      <h1 class="sr">{{ state.name }}</h1>
      <input class="name" :value="state.name" :aria-label="t.docName" maxlength="120" @change="rename" @keydown.enter="($event.target as HTMLInputElement).blur()">
      <div class="end">
        <button class="btn quiet wide" @click="history!.showModal()">{{ t.history }}</button>
        <details class="menu" @toggle="menu">
          <summary class="btn"><span class="wide">{{ t.export }}</span><span class="narrow">{{ t.more }}</span></summary>
          <div>
            <button class="narrow" @click="closeMenu($event); history!.showModal()">{{ t.history }}</button>
            <LangButton class="narrow" />
            <ThemeButton class="narrow" />
            <button :disabled="pending" @click="save_as($event, 'docx')">{{ t.exportDocx }}</button>
            <button :disabled="pending || pdf === false" @click="save_as($event, 'pdf')">{{ t.exportPdf }}</button>
            <p v-if="pdf === false">{{ t.noPdf }}</p>
          </div>
        </details>
      </div>
    </header>
    <main class="sheetpane">
      <Toolbar ref="toolbar" :editor :tick :look="content.look" :part="active" :locked="busy" :used :can-undo :can-redo @undo="undo" @redo="redo" @table="dialogs!.table()" @space="dialogs!.space()" @sign="dialogs!.sign()" @page-number="pageNumber" @link="askLink" @image="picker!.click()" @find="find" />
      <FindBar v-if="showFind" ref="findBar" :editors="stable" :tick :locked="busy" :first="wanted" @close="endFind" />
      <div ref="scroller" class="desktop">
        <component :is="'style'">{{ sheet }}</component>
        <article :key="epoch" class="paper" :class="{ dark, plainsheet: !dark }" :style="size">
          <template v-for="p in (['header', 'body', 'footer'] as const)" :key="p">
            <Editor v-if="p === 'body' || shown[p]" :ref="setPart(p)" :doc="id" :part="p" :content="p === 'body' ? content.body : shown[p]!" :look="content.look" :locked="busy" :changes :label="label(p)"
              @change="changed" @tick="tick++" @focus="active = p; been = true" @undo="undo" @redo="redo" @link="askLink" @find="find" @images="images" @menu="menuAt = $event" />
            <div v-else class="part none" :class="p"><button type="button" class="btn quiet" :disabled="busy" @click="open(p)">+ {{ t[p] }}</button></div>
          </template>
        </article>
      </div>
      <div class="statusline"><span role="status">{{ status }}</span><span>{{ t.words(total.toLocaleString(t.locale), total === 1) }}</span></div>
      <input ref="picker" type="file" accept="image/*" multiple hidden @change="pick">
    </main>
    <Chat v-model:text="draft" :state :selection="been ? words : ''" :blank :pending :open="pane === 'chat'" @send="send" @stop="stop" @show="show" @revert="revert" />
    <nav class="switch" :aria-label="t.view">
      <button class="tab" :aria-current="pane === 'page'" @click="pane = 'page'">{{ t.page }}</button>
      <button class="tab" :aria-current="pane === 'chat'" @click="pane = 'chat'">{{ t.chat }}<span v-if="state.turn || news" role="status">{{ state.turn ? t.working : t.finished }}</span></button>
    </nav>
    <dialog ref="history" aria-labelledby="history-title">
      <header><h2 id="history-title" class="rule">{{ t.history }}</h2><button class="btn quiet" @click="history!.close()">{{ t.close }}</button></header>
      <ul class="versions">
        <li v-for="(r, i) in versions" :key="r.id">
          <div><strong>{{ r.kind === 'claude' ? r.label : fromServer(r.label) }}</strong><small>{{ t.who[r.kind] }}, {{ when(r.createdAt) }}</small></div>
          <button v-if="i < versions.length - 1" class="btn" :disabled="busy" @click="goBack(r)">{{ t.back }}</button>
        </li>
      </ul>
    </dialog>
    <Dialogs ref="dialogs" :editor :look="content.look" @table="toolbar!.open('table')" />
    <ContextMenu v-if="menuAt && editor" :key="`${menuAt.x} ${menuAt.y}`" :editor :look="content.look" :part="active" :at="menuAt" @close="menuAt = null" @link="askLink" @paste="paste" @describe="toolbar!.describe()" />
    <dialog ref="linkBox" aria-labelledby="link-title">
      <header><h2 id="link-title" class="rule">{{ t.linkTitle }}</h2></header>
      <form class="body" @submit.prevent="saveLink">
        <label>{{ t.linkAddress }}<input v-model="href" class="field" autofocus autocomplete="off" spellcheck="false" :aria-invalid="badLink" @input="badLink = false"></label>
        <p v-if="badLink" class="caveat" role="alert">{{ t.linkBad }}</p>
        <div class="choices"><button type="button" class="btn" @click="linkBox!.close()">{{ t.cancel }}</button><button v-if="linked" type="button" class="btn danger" @click="dropLink">{{ t.linkRemove }}</button><button class="btn primary" :disabled="!href.trim()">{{ t.linkSave }}</button></div>
      </form>
    </dialog>
  </div>
  <main v-else class="desk"><p>{{ failed || lost ? t.lostDoc : t.opening }}</p><a class="btn" href="#">{{ t.docs }}</a></main>
  <div v-if="content && (conflict || error || lost)" class="toast" role="alert">
    <span>{{ conflict ? t.conflict : error || t.lostConnection }}</span>
    <button v-if="conflict" class="btn quiet" @click="load">{{ t.loadSaved }}</button>
    <button v-else-if="error" class="btn quiet" @click="error = ''">{{ t.dismiss }}</button>
  </div>
</template>

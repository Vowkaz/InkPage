<script setup lang="ts">
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import type { Editor as Tiptap } from '@tiptap/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { cssText } from '../../shared/look.ts'
import { pageField } from '../../shared/pieces.ts'
import { newId, PARTS } from '../../shared/text.ts'
import type { Change, DocContent, DocState, Node, Part, Person, Revision, ServerEvent } from '../../shared/types.ts'
import AccessDialog from './AccessDialog.vue'
import { api, type ApiError, download } from './api.ts'
import Chat from './Chat.vue'
import ContextMenu from './ContextMenu.vue'
import { address, countWords, run, selected } from './editing.ts'
import Dialogs from './Dialogs.vue'
import Editor from './Editor.vue'
import FindBar from './FindBar.vue'
import LangButton from './LangButton.vue'
import { keysOf } from './keys.ts'
import { fromServer, personName, t, when } from './lang.ts'
import { LiveClient } from './live.ts'
import { login } from './login.ts'
import { browserKey, myId, myName, tabKey } from './me.ts'
import MyAccount from './MyAccount.vue'
import NameButton from './NameButton.vue'
import People from './People.vue'
import { prepare } from './picture.ts'
import PixelSprite from './PixelSprite.vue'
import { account, guest, loadSession, team } from './session.ts'
import { dark } from './theme.ts'
import ShareDialog from './ShareDialog.vue'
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
/** The document was deleted, or the link that brought this person ended. */
const gone = ref(false)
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
const share = useTemplateRef('share')
const sure = useTemplateRef('sure')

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
/** The server adds it for everyone, and says so with an event. */
async function open(p: 'header' | 'footer') {
  if (!await attempt(() => api('POST', `/docs/${props.id}/part`, { part: p }))) return false
  if (!shown.value[p]) await new Promise<void>(done => { const stop = watch(() => shown.value[p], n => { if (n) { stop(); clearTimeout(late); done() } }); const late = setTimeout(() => { stop(); done() }, 5000) })
  await nextTick()
  return !!parts[p]?.editor?.commands.focus()
}

/** This person can only read, or lost the document. */
const readonly = computed(() => state.value?.role === 'read' || gone.value)
/** The owner shares by a link of this computer, and in team mode whoever manages the document says who opens it. */
const canShare = computed(() => (team.value ? state.value?.role === 'manage' : !!login.value?.local))
const canRename = computed(() => !guest.value && !readonly.value)
watch(canShare, can => { if (!can) share.value?.close() })
const lostText = computed(() => (guest.value ? t.value.lostAccess : team.value ? t.value.team.lostDoc : t.value.lostDoc))
const busy = computed(() => !!state.value?.turn || pending.value || readonly.value)
const last = computed(() => state.value?.revisions.at(-1))
const versions = computed(() => [...(state.value?.revisions ?? [])].reverse())
const selection = computed(() => { void tick.value; return editor.value ? selected(editor.value.state) : { blocks: [], text: '' } })
const words = computed(() => { const n = countWords(selection.value.text); return n ? t.value.words(n.toLocaleString(t.value.locale), n === 1) : '' })
const total = ref(0)
const blank = ref(false)
let counting: ReturnType<typeof setTimeout> | undefined
watch(tick, () => { counting ??= setTimeout(() => { counting = undefined; const d = parts.body?.editor?.state.doc; if (d) { total.value = countWords(d.textBetween(0, d.content.size, ' ')); blank.value = !total.value } }, 300) })

/* Writing together */

const me = newId()
const live = new LiveClient({
  send: body => api('POST', `/docs/${props.id}/steps`, body),
  since: (at, v) => api('GET', `/docs/${props.id}/steps?${new URLSearchParams({ epoch: at, ...Object.fromEntries(PARTS.map(p => [p, String(v[p] ?? 'none')])) })}`),
  load: () => api<DocContent>('GET', `/docs/${props.id}/content`),
}, {
  view: p => { const e = parts[p]?.editor; return e && !e.isDestroyed ? { get state() { return e.state }, dispatch: tr => e.view.dispatch(tr) } : undefined },
  restart: put,
  failed: e => { if ((e as ApiError).status) error.value = e.message },
  lost: words => { error.value = t.value.lostWords(words) },
}, me)
const { conflict, pending: unsent, sending } = live
/** The last revision there was when this content came, for undoing past the start of the editor. */
let base: Revision | undefined

/** Shows a document that came whole. */
async function put(got: DocContent) {
  const top = scroller.value?.scrollTop ?? 0
  const focused = editor.value?.isFocused ? editor.value.state.selection.from : null
  content.value = got
  shown.value = { header: got.header, footer: got.footer }
  base = last.value
  changes.value = base?.kind === 'claude' ? base.changes : []
  if (focused === null) been.value = false
  epoch.value++
  await nextTick()
  tick.value++
  if (scroller.value) scroller.value.scrollTop = top
  const e = editor.value
  if (e && focused !== null && !state.value?.turn) e.commands.focus(Math.min(focused, e.state.doc.content.size), { scrollIntoView: false })
}
let loading = false
let closed = false
let reload: ReturnType<typeof setTimeout> | undefined
/** It needs the state first, which says what can be undone and what changed. */
async function load() {
  if (content.value || loading || closed) return
  loading = true
  try {
    const got = await api<DocContent>('GET', `/docs/${props.id}/content`)
    if (closed) return
    await put(got)
    failed.value = false
    live.opened(got)
    // What others typed while it was on its way.
    live.at(state.value!.live)
  } catch { failed.value = true; if (!closed && !gone.value) { clearTimeout(reload); reload = setTimeout(load, 3000) } } finally { loading = false }
}
/** After Claude or an undo, which are not for the undo of the editor. */
async function begin(r: Revision) { if (!await live.fresh().catch(() => false)) changes.value = r.kind === 'claude' ? r.changes : [] }
const status = computed(() => (readonly.value ? t.value.readOnly : sending.value ? t.value.saving : unsent.value || state.value?.unkept ? t.value.unsaved : t.value.saved))
/** Sends what is not on the server yet, or says why it could not. */
async function settle() { if (!await live.settle()) throw new Error(conflict.value ? t.value.conflict : t.value.unsaved) }

/* The others */

const people = shallowRef<Person[]>([])
const mine = ref(0)
const others = computed(() => people.value.filter(p => p.n !== mine.value))
/** Whether someone else had a hand in it. What has no name came from a program, or from before people had one, and is the owner's, who is nobody in team mode. */
const theirs = (r: Revision) => (r.authors.length ? r.authors.some(a => a.id !== myId.value) : guest.value || team.value)
let told = ''
let soon: ReturnType<typeof setTimeout> | undefined
/** Tells the others the name and the place of this person. A failure is left for the next time. */
function tell() {
  soon = undefined
  const s = been.value ? editor.value?.state.selection : undefined
  const body = { name: myName.value, ...(s && { at: { part: parts[active.value]?.editor ? active.value : 'body', from: s.from, to: s.to } }) }
  if (JSON.stringify(body) === told || !mine.value) return
  told = JSON.stringify(body)
  void api('POST', `/docs/${props.id}/presence`, body).catch(() => { told = '' })
}
watch([tick, myName, unsent, been], () => { soon ??= setTimeout(tell, 150) })
/** Goes to where someone is. */
async function follow(p: Person) {
  const e = p.at && parts[p.at.part]?.editor
  if (!e) return
  pane.value = 'page'
  await nextTick()
  const { node } = e.view.domAtPos(Math.min(p.at!.to, e.state.doc.content.size));
  (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: 'center' })
}

/* The server */

let source: EventSource
let again: ReturnType<typeof setTimeout> | undefined
function connect() {
  source = new EventSource(`/api/docs/${props.id}/events?${new URLSearchParams({ tab: tabKey, key: browserKey, name: myName.value })}`)
  source.onmessage = m => hear(JSON.parse(m.data) as ServerEvent)
  source.onerror = async () => {
    lost.value = true
    people.value = []
    if (source.readyState !== EventSource.CLOSED) return
    // Refused, and the browser gives up: either there is no access any more, or the app is starting.
    const { status } = await api('GET', `/docs/${props.id}/content`).then(() => ({ status: 200 }), (e: ApiError) => e)
    if (closed) return
    if (status === 401 || status === 404) leave(); else again = setTimeout(connect, 3000)
  }
}
/** Also when the session ended or the mode changed, and then this page gives way to the entrance. */
function leave() { gone.value = true; lost.value = false; people.value = []; source.close(); void loadSession() }
function hear(e: ServerEvent) {
  lost.value = false
  if (e.type === 'gone') leave()
  else if (e.type === 'phase') { if (state.value?.turn) state.value.turn.phase = e.phase }
  else if (e.type === 'people') people.value = e.people
  else if (e.type === 'you') { mine.value = e.n; myId.value = e.id; told = ''; tell() }
  else if (e.type === 'steps') live.receive(e.epoch, e.batches)
  else if (e.type === 'part') {
    if (e.part === 'body' || shown.value[e.part] || content.value?.epoch !== e.epoch) return
    content.value = { ...content.value, versions: { ...content.value.versions, [e.part]: 0 } }
    shown.value[e.part] = e.node
  } else {
    const was = last.value?.id, role = state.value?.role
    state.value = e.state
    live.lock(!!e.state.turn)
    // The editors may only appear now.
    void nextTick(() => { live.at(e.state.live); if (role && role !== e.state.role) live.changed() })
    void load()
    const r = last.value
    if (content.value && r && was !== undefined && r.id !== was && (r.kind === 'claude' || r.kind === 'undo')) void begin(r)
  }
}
onMounted(() => {
  connect()
  addEventListener('beforeunload', leaving)
  addEventListener('visibilitychange', hidden)
  addEventListener('keydown', keys)
})
onBeforeUnmount(() => {
  closed = true
  void live.close()
  source.close()
  clearTimeout(reload)
  clearTimeout(again)
  clearTimeout(soon)
  clearTimeout(counting)
  removeEventListener('beforeunload', leaving)
  removeEventListener('visibilitychange', hidden)
  removeEventListener('keydown', keys)
})
function leaving(e: BeforeUnloadEvent) { if (unsent.value && !gone.value) { e.preventDefault(); void live.settle() } }
function hidden() { if (document.hidden) void live.settle() }
function keys(e: KeyboardEvent) {
  if (e.key === 'F10' && e.altKey && pane.value === 'page' && !document.querySelector('dialog[open]')) { e.preventDefault(); toolbar.value?.focus(); return }
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return
  if (e.key.toLowerCase() === 's') { e.preventDefault(); void live.settle() }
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
  if (await attempt(async () => { await settle(); await api('POST', `/docs/${props.id}/messages`, { text, model, web, ...at }) })) draft.value = ''
}
const stop = () => attempt(() => api('POST', `/docs/${props.id}/cancel`, {}))
/** Going back to before this revision also takes away what other people did. */
const risky = ref<{ revision: number; who: string } | null>(null)
function revert(revision: number) {
  const names = new Set(state.value!.revisions.filter(r => r.id >= revision && theirs(r)).flatMap(r => (r.authors.length ? r.authors.filter(a => a.id !== myId.value).map(personName) : [t.value.someone])))
  if (!names.size) return void undoTo(revision)
  risky.value = { revision, who: new Intl.ListFormat(t.value.locale).format(names) }
  sure.value!.showModal()
}
function undoAnyway() { sure.value!.close(); void undoTo(risky.value!.revision) }
function whose(r: Revision) {
  const names = r.authors.map(a => (a.id === myId.value ? t.value.who.manual : personName(a))), who = names.length ? new Intl.ListFormat(t.value.locale).format(names) : guest.value || team.value ? t.value.someone : ''
  if (r.kind === 'claude') return theirs(r) && r.authors.length ? t.value.claudeFor(who) : t.value.who.claude
  return r.kind === 'import' ? t.value.who.import : who || t.value.who[r.kind]
}
const undoTo = (revision: number) => attempt(async () => { await settle(); await api('POST', `/docs/${props.id}/revert`, { revision }) })
async function rename(e: Event) {
  const input = e.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name === state.value!.name || !(await attempt(() => api('PATCH', `/docs/${props.id}`, { name })))) input.value = state.value!.name
}

/* Undoing: first what was typed here, then the versions */

const typed = (depth: typeof undoDepth) => { const e = editor.value; return e && depth(e.state) ? e : editors.value.find(x => depth(x.state)) }
const before = computed(() => { void tick.value; return { undo: !!typed(undoDepth), redo: !!typed(redoDepth) } })
const redoes = computed(() => { void epoch.value; return !before.value.undo && base?.kind === 'undo' })
/** Someone else wrote since, and the undo of this person must not take that away. The history can, and asks first. */
const after = computed(() => { void epoch.value; return !!base && !!state.value?.revisions.some(r => r.id >= base!.id && theirs(r)) })
const canUndo = computed(() => { void epoch.value; return !busy.value && (before.value.undo || (!!base && !redoes.value && base.id !== state.value?.revisions[0]?.id && !after.value)) })
const canRedo = computed(() => !busy.value && (before.value.redo || (redoes.value && !after.value)))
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
  else if (canRedo.value) void revert(base!.id)
}
function goBack(r: Revision) { history.value!.close(); revert(r.id) }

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
  if (!shown.value[p as 'header'] && !await open(p as 'header')) return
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
const save_as = (e: Event, format: 'docx' | 'pdf') => { closeMenu(e); return attempt(async () => { if (!state.value!.turn && !readonly.value) await settle(); await download(`/docs/${props.id}/export?format=${format}`, `${state.value!.name}.${format}`) }) }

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
      <a v-if="!guest" class="btn quiet plain" href="#"><PixelSprite name="mark" :size="2" /> <span class="wide">{{ t.docs }}</span></a>
      <h1 class="sr">{{ state.name }}</h1>
      <input class="name" :value="state.name" :aria-label="t.docName" :readonly="!canRename" maxlength="120" @change="rename" @keydown.enter="($event.target as HTMLInputElement).blur()">
      <People :people="others" @go="follow" />
      <div class="end">
        <button v-if="canShare" class="btn quiet wide" @click="share!.open()">{{ t.share }}</button>
        <button class="btn quiet wide" @click="history!.showModal()">{{ t.history }}</button>
        <details class="menu" @toggle="menu">
          <summary class="btn"><span class="wide">{{ t.export }}</span><span class="narrow">{{ t.more }}</span></summary>
          <div>
            <button class="narrow" @click="closeMenu($event); history!.showModal()">{{ t.history }}</button>
            <button v-if="canShare" class="narrow" @click="closeMenu($event); share!.open()">{{ t.share }}</button>
            <MyAccount v-if="account" class="narrow" />
            <NameButton v-else class="narrow" @click="closeMenu" />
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
      <Toolbar v-if="!readonly" ref="toolbar" :editor :tick :look="content.look" :part="active" :locked="busy" :used :can-undo :can-redo @undo="undo" @redo="redo" @table="dialogs!.table()" @space="dialogs!.space()" @sign="dialogs!.sign()" @page-number="pageNumber" @link="askLink" @image="picker!.click()" @find="find" />
      <FindBar v-if="showFind" ref="findBar" :editors="stable" :tick :locked="busy" :first="wanted" @close="endFind" />
      <div ref="scroller" class="desktop">
        <component :is="'style'">{{ sheet }}</component>
        <article :key="epoch" class="paper" :class="{ dark, plainsheet: !dark }" :style="size">
          <template v-for="p in (['header', 'body', 'footer'] as const)" :key="p">
            <Editor v-if="p === 'body' || shown[p]" :ref="setPart(p)" :doc="id" :part="p" :content="p === 'body' ? content.body : shown[p]!" :look="content.look" :locked="busy" :changes :label="label(p)" :version="content.versions[p] ?? 0" :client="me" :people="others"
              @change="live.changed()" @tick="tick++" @focus="active = p; been = true" @undo="undo" @redo="redo" @link="askLink" @find="find" @images="images" @menu="menuAt = $event" />
            <div v-else-if="!readonly" class="part none" :class="p"><button type="button" class="btn quiet" :disabled="busy" @click="open(p)">+ {{ t[p] }}</button></div>
          </template>
        </article>
      </div>
      <div class="statusline"><span role="status">{{ status }}</span><span>{{ t.words(total.toLocaleString(t.locale), total === 1) }}</span></div>
      <input ref="picker" type="file" accept="image/*" multiple hidden @change="pick">
    </main>
    <Chat v-model:text="draft" :state :selection="been ? words : ''" :blank :pending :open="pane === 'chat'" :readonly @send="send" @stop="stop" @show="show" @revert="revert" />
    <nav class="switch" :aria-label="t.view">
      <button class="tab" :aria-current="pane === 'page'" @click="pane = 'page'">{{ t.page }}</button>
      <button class="tab" :aria-current="pane === 'chat'" @click="pane = 'chat'">{{ t.chat }}<span v-if="state.turn || news" role="status">{{ state.turn ? t.working : t.finished }}</span></button>
    </nav>
    <dialog ref="history" aria-labelledby="history-title">
      <header><h2 id="history-title" class="rule">{{ t.history }}</h2><button class="btn quiet" @click="history!.close()">{{ t.close }}</button></header>
      <ul class="versions">
        <li v-for="(r, i) in versions" :key="r.id">
          <div><strong>{{ r.kind === 'claude' && r.label !== 'A request to Claude' ? r.label : fromServer(r.label) }}</strong><small>{{ whose(r) }}, {{ when(r.createdAt) }}</small></div>
          <button v-if="i < versions.length - 1" class="btn" :disabled="busy" @click="goBack(r)">{{ t.back }}</button>
        </li>
      </ul>
    </dialog>
    <dialog ref="sure" aria-labelledby="sure-title">
      <header><h2 id="sure-title" class="rule">{{ t.othersTitle }}</h2></header>
      <div class="body">
        <p>{{ t.othersBody(risky?.who ?? '') }}</p>
        <div class="choices"><button class="btn" @click="sure!.close()">{{ t.cancel }}</button><button class="btn danger" @click="undoAnyway">{{ t.othersYes }}</button></div>
      </div>
    </dialog>
    <AccessDialog v-if="team" ref="share" :doc="id" />
    <ShareDialog v-else-if="login?.local" ref="share" :doc="id" />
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
  <main v-else class="desk"><p>{{ failed || lost || gone ? lostText : t.opening }}</p><a v-if="!guest" class="btn" href="#">{{ t.docs }}</a></main>
  <div v-if="content && state && (gone || conflict || error || lost || state.unkept)" class="toast" role="alert">
    <span>{{ gone ? lostText : conflict ? t.conflict : error || (lost ? t.lostConnection : t.server.notKept) }}</span>
    <button v-if="conflict && !gone" class="btn quiet" @click="attempt(() => live.discard())">{{ t.loadSaved }}</button>
    <button v-else-if="error && !gone" class="btn quiet" @click="error = ''">{{ t.dismiss }}</button>
  </div>
</template>

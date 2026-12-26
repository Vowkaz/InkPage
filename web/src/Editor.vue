<script setup lang="ts">
import { Editor, Extension } from '@tiptap/core'
import { Dropcursor, Gapcursor, Selection, UndoRedo } from '@tiptap/extensions'
import { markRaw, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { extensions } from '../../shared/schema.ts'
import type { Change, Look, Node, Part, Person } from '../../shared/types.ts'
import { cursorsKey, drawCursors, imageView, Ink, marksKey } from './editing.ts'
import { personName, t } from './lang.ts'
import { liveSteps, mendedThere } from './live.ts'

const props = defineProps<{ doc: number; part: Part; content: Node; look: Look; locked: boolean; changes: Change[]; label: string; /** How many steps this content has had, and what this page is called in them. */ version: number; client: string; people: Person[] }>()
const emit = defineEmits<{ change: []; tick: []; focus: []; undo: []; redo: []; link: []; find: []; images: [files: File[], pos?: number]; menu: [at: { x: number; y: number }] }>()
const host = useTemplateRef('host')
const editor = shallowRef<Editor>()
defineExpose({ editor })

const src = (path: string) => `/api/docs/${props.doc}/media?path=${encodeURIComponent(path)}`
onMounted(() => {
  const list = extensions({ media: src, owner: String(props.doc), look: () => props.look }).map(e => (e.name === 'image' ? (e as any).extend({ addNodeView: () => imageView(src) }) : e))
  editor.value = markRaw(new Editor({
    element: host.value!, content: props.content, editable: !props.locked, injectCSS: true,
    extensions: [...list, Extension.create({ name: 'live', addProseMirrorPlugins: () => [liveSteps(props.version, props.client), mendedThere()] }), UndoRedo, Dropcursor.configure({ color: 'var(--carbon)', width: 2 }), Gapcursor, Selection,
      Ink.configure({ look: props.look, part: props.part, start: props.part === 'body' ? t.value.start : '', gone: t.value.gone, undo: () => emit('undo'), redo: () => emit('redo'), link: () => emit('link'), find: () => emit('find'), images: (f, pos) => emit('images', f, pos), places: t.value.image.places, menu: at => emit('menu', at) })],
    editorProps: { attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': props.label, spellcheck: 'true' } },
    onUpdate: () => emit('change'), onTransaction: () => emit('tick'), onFocus: () => emit('focus'),
  }))
  draw()
  meet()
  emit('tick')
})
onBeforeUnmount(() => editor.value?.destroy())
const draw = () => { const e = editor.value; if (e) e.view.dispatch(e.state.tr.setMeta(marksKey, props.changes)) }
const meet = () => { const e = editor.value; if (e) e.view.dispatch(e.state.tr.setMeta(cursorsKey, drawCursors(e.state.doc, props.people.filter(p => p.at?.part === props.part), personName))) }
watch(() => props.changes, draw)
watch(() => props.people, meet)
watch(() => props.locked, on => editor.value?.setEditable(!on, false))
</script>

<template>
  <div ref="host" class="part" :class="part" />
</template>

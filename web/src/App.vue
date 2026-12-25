<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import Doc from './Doc.vue'
import Home from './Home.vue'
import SettingsBar from './SettingsBar.vue'

const read = () => Number(/^#doc-(\d+)$/.exec(location.hash)?.[1] ?? 0)
const id = ref(read())
const update = () => { id.value = read() }
onMounted(() => addEventListener('hashchange', update))
onUnmounted(() => removeEventListener('hashchange', update))
</script>

<template>
  <Doc v-if="id" :id="id" :key="id" />
  <Home v-else />
  <SettingsBar />
</template>

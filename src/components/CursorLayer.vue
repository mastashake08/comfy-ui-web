<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { useVueFlow } from '@vue-flow/core'
import { collab } from '@/lib/collab.js'

const { viewport } = useVueFlow('comfy-graph')
const now = ref(Date.now())
let timer = null
onMounted(() => (timer = setInterval(() => (now.value = Date.now()), 1000)))
onBeforeUnmount(() => clearInterval(timer))

// Cursors are sent in graph coordinates; place them using our own pan/zoom.
const cursors = computed(() =>
  collab.peers
    .filter((p) => p.id !== collab.self?.id && collab.cursors[p.id])
    .map((p) => {
      const c = collab.cursors[p.id]
      const { x, y, zoom } = viewport.value
      return { ...p, left: c.x * zoom + x, top: c.y * zoom + y, idle: now.value - c.t > 8000 }
    }),
)
</script>

<template>
  <div class="pointer-events-none absolute inset-0 z-20 overflow-hidden">
    <div
      v-for="c in cursors"
      :key="c.id"
      class="absolute top-0 left-0 transition-[transform,opacity] duration-75 ease-linear"
      :style="{ transform: `translate(${c.left}px, ${c.top}px)`, opacity: c.idle ? 0.35 : 1 }"
    >
      <svg width="18" height="20" viewBox="0 0 18 20" class="drop-shadow-[0_2px_4px_rgb(0_0_0/0.6)]">
        <path d="M1 1 L1 16 L5.5 12 L8.5 19 L11 18 L8 11 L14 11 Z" :fill="c.color" stroke="#0b0d12" stroke-width="1.2" stroke-linejoin="round" />
      </svg>
      <span
        class="absolute top-4 left-3 rounded-md px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-black shadow-md"
        :style="{ background: c.color }"
      >
        {{ c.name }}
      </span>
    </div>
  </div>
</template>

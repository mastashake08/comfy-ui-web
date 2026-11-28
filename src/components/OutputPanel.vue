<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { useVueFlow } from '@vue-flow/core'
import { Square, ListX, X, Trash2, Download, ChevronLeft, ChevronRight, ImageIcon, Loader2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { state, client, defs, toast } from '@/lib/store.js'

const { findNode } = useVueFlow('comfy-graph')

const lightboxIndex = ref(-1)
const lightbox = computed(() => state.gallery[lightboxIndex.value] ?? null)
const queue = ref({ running: [], pending: [] })
let timer = null

const runningLabel = computed(() => {
  const r = state.running
  if (!r) return ''
  if (!r.nodeId) return 'Starting…'
  const data = findNode(r.nodeId)?.data
  const name = data?.title || defs.value[data?.classType]?.displayName
  return name ? `${name} #${r.nodeId}` : `Node #${r.nodeId}`
})
const pct = computed(() => (state.running?.max ? Math.round((state.running.value / state.running.max) * 100) : 0))

async function refreshQueue() {
  if (state.connection !== 'connected') return
  try {
    const q = await client.getQueue()
    queue.value = { running: q.queue_running ?? [], pending: q.queue_pending ?? [] }
  } catch {
    /* ignore transient errors */
  }
}

async function act(fn, ok) {
  try {
    await fn()
    if (ok) toast(ok, 'success', 2500)
    refreshQueue()
  } catch (e) {
    toast(e.message, 'error')
  }
}

function step(delta) {
  const i = lightboxIndex.value + delta
  if (i >= 0 && i < state.gallery.length) lightboxIndex.value = i
}

function keydown(ev) {
  if (lightboxIndex.value < 0) return
  if (ev.key === 'ArrowRight') step(1)
  if (ev.key === 'ArrowLeft') step(-1)
}

onMounted(() => {
  refreshQueue()
  timer = setInterval(refreshQueue, 3000)
  window.addEventListener('keydown', keydown)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  window.removeEventListener('keydown', keydown)
})
</script>

<template>
  <aside class="flex min-h-0 flex-col overflow-hidden border-l bg-sidebar">
    <section class="space-y-3 p-3">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold">Queue</h2>
        <Badge variant="secondary" class="tabular-nums">{{ state.queueRemaining }} remaining</Badge>
        <span class="flex-1" />
        <Button variant="destructive" size="xs" :disabled="!state.running || state.connection !== 'connected'" title="Stop the current run" @click="act(() => client.interrupt(), 'Interrupt sent')">
          <Square /> Stop
        </Button>
        <Button variant="outline" size="xs" :disabled="!queue.pending.length || state.connection !== 'connected'" title="Remove all pending items" @click="act(() => client.clearQueue(), 'Queue cleared')">
          <ListX /> Clear
        </Button>
      </div>

      <div v-if="state.running" class="space-y-1.5 rounded-lg border bg-card p-2.5">
        <div class="flex items-center gap-2 text-xs">
          <Loader2 class="size-3.5 animate-spin text-success" />
          <span class="min-w-0 flex-1 truncate">{{ runningLabel }}</span>
          <span v-if="state.running.max" class="tabular-nums text-muted-foreground">{{ state.running.value }}/{{ state.running.max }}</span>
        </div>
        <Progress :model-value="pct" class="h-1.5 [&>*]:bg-success" />
      </div>

      <ul v-if="queue.pending.length" class="max-h-32 space-y-0.5 overflow-y-auto">
        <li v-for="item in queue.pending" :key="item[1]" class="flex items-center justify-between rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
          <span class="tabular-nums">#{{ item[0] }} · {{ Object.keys(item[2] ?? {}).length }} nodes</span>
          <Button variant="ghost" size="icon-xs" title="Remove from queue" @click="act(() => client.deleteQueueItems([item[1]]))">
            <X />
          </Button>
        </li>
      </ul>
    </section>

    <template v-if="state.preview">
      <Separator />
      <section class="p-3">
        <p class="mb-2 text-xs text-muted-foreground">Live preview</p>
        <img :src="state.preview" alt="Sampler preview" class="block w-full rounded-lg" />
      </section>
    </template>

    <Separator />
    <div class="flex items-center gap-2 px-3 pt-3 pb-2">
      <h2 class="text-sm font-semibold">Results</h2>
      <Badge v-if="state.gallery.length" variant="secondary" class="tabular-nums">{{ state.gallery.length }}</Badge>
      <span class="flex-1" />
      <Button v-if="state.gallery.length" variant="ghost" size="xs" @click="state.gallery.splice(0)"><Trash2 /> Clear</Button>
    </div>
    <ScrollArea class="min-h-0 flex-1">
      <div v-if="!state.gallery.length" class="flex flex-col items-center gap-2 px-6 py-12 text-center text-sm text-muted-foreground">
        <ImageIcon class="size-6" />
        Images you generate show up here.
      </div>
      <div class="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-1.5 px-3 pb-3">
        <button
          v-for="(img, i) in state.gallery"
          :key="img.url + img.time"
          class="aspect-square overflow-hidden rounded-lg border bg-muted transition hover:ring-2 hover:ring-ring"
          @click="lightboxIndex = i"
        >
          <img :src="img.url" :alt="img.filename" loading="lazy" class="size-full object-cover" />
        </button>
      </div>
    </ScrollArea>

    <Dialog :open="!!lightbox" @update:open="(o) => !o && (lightboxIndex = -1)">
      <DialogContent class="flex max-h-[92vh] flex-col gap-3 sm:max-w-[min(92vw,1100px)]">
        <template v-if="lightbox">
          <DialogTitle class="truncate pr-8 text-sm">{{ lightbox.filename }}</DialogTitle>
          <DialogDescription class="sr-only">Generated image preview</DialogDescription>
          <img :src="lightbox.url" :alt="lightbox.filename" class="min-h-0 flex-1 rounded-lg object-contain" />
          <div class="flex items-center gap-2">
            <Button variant="outline" size="icon-sm" :disabled="lightboxIndex <= 0" title="Previous (←)" @click="step(-1)"><ChevronLeft /></Button>
            <Button variant="outline" size="icon-sm" :disabled="lightboxIndex >= state.gallery.length - 1" title="Next (→)" @click="step(1)"><ChevronRight /></Button>
            <span class="flex-1 text-xs tabular-nums text-muted-foreground">{{ lightboxIndex + 1 }} / {{ state.gallery.length }}</span>
            <Button as="a" :href="lightbox.url" :download="lightbox.filename" target="_blank" rel="noopener" size="sm"><Download /> Download</Button>
          </div>
        </template>
      </DialogContent>
    </Dialog>
  </aside>
</template>

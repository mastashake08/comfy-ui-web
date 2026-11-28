<script setup>
import { computed, ref, watch, onMounted, nextTick } from 'vue'
import { Search, ChevronRight, Boxes } from '@lucide/vue'
import { cn } from '@/lib/utils'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Badge } from '@/components/ui/badge'
import { defs } from '@/lib/store.js'

const props = defineProps({
  autofocus: Boolean,
  popup: Boolean,
})
const emit = defineEmits(['pick', 'close'])

const query = ref('')
const active = ref(0)
const root = ref(null)

const all = computed(() =>
  Object.values(defs.value)
    .filter((d) => !d.deprecated)
    .sort((a, b) => a.displayName.localeCompare(b.displayName)),
)

function score(def, terms) {
  const name = def.displayName.toLowerCase()
  const hay = `${name} ${def.classType.toLowerCase()} ${def.category.toLowerCase()}`
  let s = 0
  for (const t of terms) {
    const i = hay.indexOf(t)
    if (i < 0) return -1
    s += name.startsWith(t) ? 4 : i === 0 || hay[i - 1] === ' ' ? 2 : 1
  }
  return s
}

const results = computed(() => {
  const terms = query.value.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return all.value
    .map((d) => [d, score(d, terms)])
    .filter(([, s]) => s >= 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 80)
    .map(([d]) => d)
})

const tree = computed(() => {
  const cats = new Map()
  for (const d of all.value) {
    const top = d.category.split('/')[0]
    if (!cats.has(top)) cats.set(top, [])
    cats.get(top).push(d)
  }
  return [...cats.entries()].sort((a, b) => a[0].localeCompare(b[0]))
})

watch(query, () => (active.value = 0))
watch(active, async (i) => {
  await nextTick()
  root.value?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' })
})

function onKey(ev) {
  if (ev.key === 'ArrowDown') {
    active.value = Math.min(active.value + 1, results.value.length - 1)
    ev.preventDefault()
  } else if (ev.key === 'ArrowUp') {
    active.value = Math.max(active.value - 1, 0)
    ev.preventDefault()
  } else if (ev.key === 'Enter' && results.value[active.value]) {
    emit('pick', results.value[active.value].classType)
  } else if (ev.key === 'Escape') {
    emit('close')
  }
}

function onDragStart(ev, def) {
  ev.dataTransfer.setData('application/x-comfy-node', def.classType)
  ev.dataTransfer.effectAllowed = 'copy'
}

onMounted(async () => {
  if (props.autofocus) {
    await nextTick()
    root.value?.querySelector('input')?.focus()
  }
})

const itemClass =
  'flex w-full cursor-pointer flex-col items-start rounded-md px-2 py-1.5 text-left text-sm outline-none select-none hover:bg-muted'
</script>

<template>
  <div
    ref="root"
    :class="cn('flex min-h-0 flex-1 flex-col', popup && 'max-h-96 w-80 rounded-xl border bg-popover text-popover-foreground shadow-2xl shadow-black/50')"
  >
    <div class="p-2">
      <InputGroup>
        <InputGroupAddon><Search /></InputGroupAddon>
        <InputGroupInput v-model="query" type="search" placeholder="Search nodes…" @keydown="onKey" />
      </InputGroup>
    </div>

    <ScrollArea class="min-h-0 flex-1">
      <div class="px-2 pb-2">
        <template v-if="query">
          <button
            v-for="(d, i) in results"
            :key="d.classType"
            :data-index="i"
            draggable="true"
            :title="d.description || d.classType"
            :class="cn(itemClass, i === active && 'bg-muted')"
            @dragstart="onDragStart($event, d)"
            @mouseenter="active = i"
            @click="emit('pick', d.classType)"
          >
            <span class="font-medium">{{ d.displayName }}</span>
            <span class="text-xs text-muted-foreground">{{ d.category }}</span>
          </button>
          <p v-if="!results.length" class="py-6 text-center text-sm text-muted-foreground">No matching nodes</p>
        </template>

        <template v-else-if="!popup">
          <Collapsible v-for="[cat, items] in tree" :key="cat" v-slot="{ open }">
            <CollapsibleTrigger
              class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm capitalize hover:bg-muted"
            >
              <ChevronRight :class="cn('size-3.5 text-muted-foreground transition-transform', open && 'rotate-90')" />
              <span class="flex-1 truncate text-left">{{ cat }}</span>
              <Badge variant="secondary" class="tabular-nums">{{ items.length }}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div class="ml-3.5 border-l pl-1.5">
                <button
                  v-for="d in items"
                  :key="d.classType"
                  draggable="true"
                  :title="`${d.category}\n${d.description || d.classType}`"
                  :class="itemClass"
                  @dragstart="onDragStart($event, d)"
                  @click="emit('pick', d.classType)"
                >
                  {{ d.displayName }}
                </button>
              </div>
            </CollapsibleContent>
          </Collapsible>
          <div v-if="!tree.length" class="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
            <Boxes class="size-6" />
            Connect to a ComfyUI server to load nodes.
          </div>
        </template>
        <p v-else class="px-2 pb-1 text-xs text-muted-foreground">Type to search {{ all.length }} nodes</p>
      </div>
    </ScrollArea>
  </div>
</template>

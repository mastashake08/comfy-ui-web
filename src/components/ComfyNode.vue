<script setup>
import { computed, ref, nextTick, watch } from 'vue'
import { Handle, Position, useVueFlow } from '@vue-flow/core'
import { ChevronDown, ChevronRight, Dices, EyeOff, Eye, Upload, X, TriangleAlert, Link2, Unplug, Plus, Minus, Package, MessageSquareText, Sparkles, Layers, Clapperboard, AudioLines, Scissors, Image as ImageIco, Cloud, Wrench, Box } from '@lucide/vue'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Progress } from '@/components/ui/progress'
import { defs, state, client, refreshDefs, toast } from '@/lib/store.js'
import { collab } from '@/lib/collab.js'
import { typeColor, SEED_CONTROLS, categoryStyle } from '@/lib/nodeDefs.js'
import { outHandle, nodeInputs, fillDefaults } from '@/lib/workflow.js'

const props = defineProps({
  id: { type: String, required: true },
  data: { type: Object, required: true },
  selected: Boolean,
})

const { edges, removeNodes } = useVueFlow('comfy-graph')

const def = computed(() => defs.value[props.data.classType])
const title = computed(() => props.data.title || def.value?.displayName || props.data.classType)
const connected = computed(() => {
  const set = new Set()
  for (const e of edges.value) if (e.target === props.id) set.add(e.targetHandle)
  return set
})
// Concrete inputs for the current settings: dynamic dropdown children, grow-slots, group rows.
const inputs = computed(() => (def.value ? nodeInputs(def.value, props.data, connected.value) : []))
const linkInputs = computed(() => inputs.value.filter((i) => !i.widget && i.kind !== 'dyngroup'))
const widgetInputs = computed(() => inputs.value.filter((i) => i.widget || i.kind === 'dyngroup'))
// Newly revealed widgets (e.g. after picking another dropdown option) need values.
watch(inputs, () => def.value && fillDefaults(def.value, props.data, connected.value), { immediate: true })

function setRows(input, count) {
  props.data.rows = { ...props.data.rows, [input.name]: Math.min(input.max, Math.max(input.min, count)) }
}

function indent(input) {
  return { paddingLeft: `${12 + (input.depth ?? 0) * 12}px` }
}

const isRunning = computed(() => state.running?.nodeId === props.id)
const progress = computed(() => (isRunning.value && state.running.max ? (state.running.value / state.running.max) * 100 : 0))
const errors = computed(() => state.nodeErrors[props.id] ?? [])
const outputs = computed(() => state.nodeOutputs[props.id] ?? [])
const collapsed = computed(() => !!props.data.collapsed)
const SEED_LABELS = { fixed: 'fixed', increment: '+1', decrement: '−1', randomize: 'random' }

const ICONS = { loader: Package, conditioning: MessageSquareText, sampling: Sparkles, latent: Layers, video: Clapperboard, audio: AudioLines, mask: Scissors, image: ImageIco, api: Cloud, utility: Wrench, other: Box }
const catStyle = computed(() => categoryStyle(def.value?.category))
const categoryIcon = computed(() => ICONS[catStyle.value.icon] ?? Box)
const accentStyle = computed(() => ({ '--hue': def.value ? catStyle.value.hue : 0 }))
const editingTitle = ref(false)
const titleInput = ref(null)

function setWidget(name, value) {
  props.data.widgets[name] = value
}

function numberInput(input, ev) {
  let v = Number(ev.target.value)
  if (!Number.isFinite(v)) return
  const { min, max, round } = input.options
  if (min !== undefined) v = Math.max(min, v)
  if (max !== undefined) v = Math.min(max, v)
  if (input.type === 'INT') v = Math.round(v)
  else if (round) v = Math.round(v / round) * round
  setWidget(input.name, v)
  ev.target.value = v
}

function step(input) {
  if (input.options.step !== undefined) {
    // Legacy ComfyUI FLOAT step values are 10x the real step.
    return input.type === 'FLOAT' ? input.options.round || input.options.step / 10 || 0.01 : input.options.step
  }
  return input.type === 'INT' ? 1 : 0.01
}

function randomizeSeed(input) {
  const max = Math.min(input.options.max ?? 2 ** 32, 2 ** 50)
  setWidget(input.name, Math.floor(Math.random() * max))
}

async function upload(input, ev) {
  const file = ev.target.files?.[0]
  ev.target.value = ''
  if (!file) return
  try {
    const res = await client.uploadImage(file)
    const name = res.subfolder ? `${res.subfolder}/${res.name}` : res.name
    await refreshDefs()
    setWidget(input.name, name)
    toast(`Uploaded ${name}`, 'success')
  } catch (e) {
    toast(`Upload failed: ${e.message}`, 'error')
  }
}

function inputPreview(input) {
  // Guests can't reach the host's server, so there's nothing to preview.
  if (!input.options.image_upload || collab.role === 'guest') return null
  const value = props.data.widgets[input.name]
  if (!value) return null
  const parts = String(value).split('/')
  const filename = parts.pop()
  return client.viewUrl({ filename, subfolder: parts.join('/'), type: 'input' })
}

async function startEditTitle() {
  editingTitle.value = true
  await nextTick()
  titleInput.value?.focus()
  titleInput.value?.select()
}

function finishTitle(ev) {
  const v = ev.target.value.trim()
  props.data.title = v && v !== def.value?.displayName ? v : undefined
  editingTitle.value = false
}
</script>

<template>
  <div
    class="cnode relative w-[340px] rounded-2xl text-card-foreground"
    :style="accentStyle"
    :data-selected="selected"
    :data-state="errors.length ? 'error' : isRunning ? 'running' : state.executedNodes.has(id) ? 'done' : undefined"
    :class="cn(data.muted && 'opacity-40 saturate-0', !def && 'cnode-unknown')"
  >
    <header class="relative flex items-center gap-2 overflow-hidden rounded-t-2xl py-2 pr-1.5 pl-2.5" @dblclick.stop="startEditTitle">
      <span class="cnode-chip relative flex size-7 shrink-0 items-center justify-center rounded-lg">
        <component :is="categoryIcon" class="size-4" />
      </span>
      <div class="min-w-0 flex-1 leading-tight">
        <input
          v-if="editingTitle"
          ref="titleInput"
          class="nodrag h-6 w-full rounded-md border border-ring bg-background px-1.5 text-sm font-semibold outline-none"
          :value="title"
          @blur="finishTitle"
          @keydown.enter="finishTitle"
          @keydown.esc="editingTitle = false"
        />
        <div v-else class="truncate text-[13px] font-semibold tracking-tight" :title="`${data.classType} #${id}`">{{ title }}</div>
        <div class="truncate text-[10px] tracking-wide text-muted-foreground uppercase">
          {{ def?.category?.split('/').pop() || 'unknown' }} · #{{ id }}
        </div>
      </div>
      <div class="cnode-actions flex items-center">
        <Button variant="ghost" size="icon-xs" class="nodrag text-muted-foreground" :title="collapsed ? 'Expand' : 'Collapse'" @click="data.collapsed = !collapsed">
          <ChevronRight v-if="collapsed" />
          <ChevronDown v-else />
        </Button>
        <Button variant="ghost" size="icon-xs" class="nodrag text-muted-foreground" :title="data.muted ? 'Unmute' : 'Mute (skip this node)'" @click="data.muted = !data.muted">
          <EyeOff v-if="data.muted" />
          <Eye v-else />
        </Button>
        <Button variant="ghost" size="icon-xs" class="nodrag text-muted-foreground hover:text-destructive" title="Delete node" @click="removeNodes(id)">
          <X />
        </Button>
      </div>
      <Progress v-if="isRunning" :model-value="progress" class="absolute inset-x-0 bottom-0 h-[3px] rounded-none bg-transparent [&>*]:bg-(--accent-c)" />
    </header>

    <p v-if="!def && !state.defsLoaded" class="flex items-start gap-2 px-3 py-2 text-xs text-muted-foreground">
      <Unplug class="mt-0.5 size-3.5 shrink-0" />
      Not connected. “{{ data.classType }}” will load when the app reaches a ComfyUI server.
    </p>
    <p v-else-if="!def" class="flex items-start gap-2 px-3 py-2 text-xs text-destructive">
      <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />
      <span>
        The connected server has no “{{ data.classType }}” node. If it's a custom node, install it (e.g. with
        ComfyUI-Manager), restart ComfyUI, then reconnect. Its saved settings are kept.
      </span>
    </p>

    <div v-else-if="!collapsed" class="space-y-0.5 pt-1.5 pb-2">
      <div class="flex justify-between gap-4">
        <div class="flex flex-col">
          <div v-for="input in linkInputs" :key="input.name" class="relative py-0.5 pr-3 text-xs" :style="indent(input)">
            <Handle type="target" :position="Position.Left" :id="input.name" class="sock" :style="{ background: typeColor(input.type), color: typeColor(input.type) }" :title="`${input.name} (${input.type})`" />
            <span :class="input.optional && 'text-muted-foreground'">{{ input.label }}</span>
          </div>
        </div>
        <div class="flex flex-col items-end">
          <div v-for="(out, i) in def.outputs" :key="i" class="relative px-3 py-0.5 text-xs">
            <span>{{ out.name }}<template v-if="out.isList"> ⋮</template></span>
            <Handle type="source" :position="Position.Right" :id="outHandle(i)" class="sock" :style="{ background: typeColor(out.type), color: typeColor(out.type) }" :title="out.type" />
          </div>
        </div>
      </div>

      <div
        v-for="input in widgetInputs"
        :key="input.name"
        class="widget-row relative flex flex-wrap items-center gap-1.5 py-0.5 pr-2.5"
        :style="indent(input)"
        :data-linked="connected.has(input.name)"
      >
        <template v-if="input.kind === 'dyngroup'">
          <span class="flex-1 text-xs font-medium">{{ input.label }}</span>
          <span class="text-xs tabular-nums text-muted-foreground">{{ input.rowCount }}</span>
          <Button variant="outline" size="icon-xs" class="nodrag" :disabled="input.rowCount <= input.min" :title="`Remove ${input.groupName}`" @click="setRows(input, input.rowCount - 1)"><Minus /></Button>
          <Button variant="outline" size="icon-xs" class="nodrag" :disabled="input.rowCount >= input.max" :title="`Add ${input.groupName}`" @click="setRows(input, input.rowCount + 1)"><Plus /></Button>
        </template>
        <template v-else>
        <Handle
          v-if="input.kind === 'plain' && !input.groupOf"
          type="target"
          :position="Position.Left"
          :id="input.name"
          class="sock small"
          :style="{ background: typeColor(input.type), color: typeColor(input.type) }"
          :title="`${input.type} — connect to drive this widget`"
        />
        <label class="w-[88px] shrink-0 truncate text-xs text-muted-foreground" :title="`${input.name}${input.options.tooltip ? '\n' + input.options.tooltip : ''}`">
          <template v-if="input.groupOf">{{ input.row + 1 }}· </template>{{ input.label }}
        </label>

        <span v-if="connected.has(input.name)" class="flex items-center gap-1 text-xs text-primary italic">
          <Link2 class="size-3" /> linked
        </span>

        <template v-else-if="input.type === 'COMBO'">
          <NativeSelect
            size="sm"
            class="nodrag nowheel min-w-24 flex-1 [&_select]:text-xs"
            :model-value="data.widgets[input.name]"
            @update:model-value="(v) => setWidget(input.name, v)"
          >
            <NativeSelectOption v-if="!input.values.includes(data.widgets[input.name])" :value="data.widgets[input.name]">
              {{ data.widgets[input.name] }} (missing)
            </NativeSelectOption>
            <NativeSelectOption v-for="v in input.values" :key="v" :value="v">{{ v }}</NativeSelectOption>
          </NativeSelect>
          <Button v-if="input.options.image_upload && collab.role !== 'guest'" as="label" variant="outline" size="icon-sm" class="nodrag cursor-pointer" title="Upload image">
            <Upload />
            <input type="file" accept="image/*" hidden @change="upload(input, $event)" />
          </Button>
          <img
            v-if="inputPreview(input)"
            :src="inputPreview(input)"
            alt=""
            class="mt-1 max-h-56 w-full basis-full rounded-md bg-muted object-contain"
          />
        </template>

        <template v-else-if="input.type === 'INT' || input.type === 'FLOAT'">
          <Input
            type="number"
            class="nodrag h-7 min-w-20 flex-1 basis-0 px-2 text-xs tabular-nums md:text-xs"
            :model-value="data.widgets[input.name]"
            :min="input.options.min"
            :max="input.options.max"
            :step="step(input)"
            @change="numberInput(input, $event)"
          />
          <template v-if="input.seedControl">
            <NativeSelect
              size="sm"
              class="nodrag nowheel w-[84px] [&_select]:pr-6 [&_select]:text-xs"
              title="Control after generate"
              :model-value="data.control[input.name]"
              @update:model-value="(v) => (data.control[input.name] = v)"
            >
              <NativeSelectOption v-for="m in SEED_CONTROLS" :key="m" :value="m">{{ SEED_LABELS[m] }}</NativeSelectOption>
            </NativeSelect>
            <Button variant="ghost" size="icon-xs" class="nodrag" title="New random seed" @click="randomizeSeed(input)">
              <Dices />
            </Button>
          </template>
        </template>

        <Switch
          v-else-if="input.type === 'BOOLEAN'"
          class="nodrag"
          :model-value="!!data.widgets[input.name]"
          @update:model-value="(v) => setWidget(input.name, v)"
        />

        <Textarea
          v-else-if="input.options.multiline"
          class="nodrag nowheel max-h-60 min-h-20 basis-full resize-y px-2 py-1.5 text-xs leading-relaxed md:text-xs"
          :model-value="data.widgets[input.name]"
          :placeholder="input.options.placeholder"
          @update:model-value="(v) => setWidget(input.name, v)"
        />
        <Input
          v-else
          class="nodrag h-7 min-w-20 flex-1 basis-0 px-2 text-xs md:text-xs"
          :model-value="data.widgets[input.name]"
          :placeholder="input.options.placeholder"
          @update:model-value="(v) => setWidget(input.name, v)"
        />
        </template>
      </div>

      <div v-if="outputs.length" class="grid grid-cols-[repeat(auto-fill,minmax(90px,1fr))] gap-1 px-2.5 pt-1.5">
        <a v-for="o in outputs" :key="o.url" :href="o.url" target="_blank" rel="noopener" class="nodrag">
          <img :src="o.url" :alt="o.filename" loading="lazy" class="block w-full rounded-md" />
        </a>
      </div>
    </div>

    <ul v-if="errors.length" class="space-y-1 border-t px-3 py-2 text-xs text-destructive">
      <li v-for="(e, i) in errors" :key="i" class="flex gap-1.5"><TriangleAlert class="mt-0.5 size-3 shrink-0" />{{ e }}</li>
    </ul>

    <!-- Keep handles mounted while collapsed so edges stay attached. -->
    <template v-if="collapsed && def">
      <Handle v-for="input in linkInputs" :key="'c' + input.name" type="target" :position="Position.Left" :id="input.name" class="sock ghost" />
      <Handle v-for="(o, i) in def.outputs" :key="'co' + i" type="source" :position="Position.Right" :id="outHandle(i)" class="sock ghost" />
    </template>
  </div>
</template>

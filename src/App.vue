<script setup>
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { VueFlow, useVueFlow } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'
import ComfyNode from './components/ComfyNode.vue'
import NodeSearch from './components/NodeSearch.vue'
import OutputPanel from './components/OutputPanel.vue'
import {
  PanelLeft,
  PanelRight,
  FolderOpen,
  Save,
  FileJson,
  Sparkles,
  Trash2,
  LayoutGrid,
  Play,
  Loader2,
  ChevronDown,
  Server,
  Workflow,
  HardDrive,
} from '@lucide/vue'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { Separator } from '@/components/ui/separator'
import { Toaster } from '@/components/ui/sonner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import PwaPrompt from './components/PwaPrompt.vue'
import CollabMenu from './components/CollabMenu.vue'
import ModelManager from './components/ModelManager.vue'
import CursorLayer from './components/CursorLayer.vue'
import { collab, initCollab, sendCursor, requestQueue } from './lib/collab.js'
import { state, defs, connect, queuePrompt, toast } from './lib/store.js'
import { toast as sonner } from 'vue-sonner'

function toastAction(message, label, onClick) {
  sonner.warning(message, { duration: 12000, action: { label, onClick } })
}
import { typesCompatible, typeColor } from './lib/nodeDefs.js'
import {
  FORMAT,
  makeNode,
  makeEdge,
  nextId,
  idSpace,
  outIndex,
  toPrompt,
  nextSeed,
  layout,
  fromApiPrompt,
  fromUiWorkflow,
  isApiPrompt,
  isUiWorkflow,
  readPngMetadata,
  defaultPrompt,
  PromptBuildError,
  hydrateNode,
  nodeInputs,
} from './lib/workflow.js'

const GRAPH_KEY = 'comfy-ui-web:graph'
const FLOW_ID = 'comfy-graph'

const {
  nodes,
  edges,
  addNodes,
  addEdges,
  removeEdges,
  setNodes,
  setEdges,
  onConnect,
  project,
  fitView,
  toObject,
  getSelectedNodes,
  getViewport,
  setViewport,
  addSelectedNodes,
  removeSelectedElements,
  findNode,
  findEdge,
  removeNodes,
} = useVueFlow(FLOW_ID)

const wrapper = ref(null)
const fileInput = ref(null)
const serverDraft = ref(state.serverUrl)
const showSettings = ref(false)
const showModels = ref(false)
const narrowQuery = window.matchMedia('(max-width: 900px)')
const narrow = ref(narrowQuery.matches)
const showLibrary = ref(!narrow.value)
const showOutputs = ref(!narrow.value)
narrowQuery.addEventListener('change', (e) => {
  narrow.value = e.matches
  showLibrary.value = showOutputs.value = !e.matches
})
// On phones the panels are overlays: only one open at a time.
watch(showLibrary, (v) => v && narrow.value && (showOutputs.value = false))
watch(showOutputs, (v) => v && narrow.value && (showLibrary.value = false))
const quickAdd = ref(null) // { x, y, flow: {x, y} }
const batch = ref(1)
const queueing = ref(false)

// ---------------------------------------------------------------- connections

function socketTypes(conn) {
  const src = findNode(conn.source)
  const tgt = findNode(conn.target)
  const out = defs.value[src?.data.classType]?.outputs[outIndex(conn.sourceHandle)]
  const def = defs.value[tgt?.data.classType]
  const input = def && inputsOf(tgt, def, conn.targetHandle).find((i) => i.name === conn.targetHandle)
  return { out, input }
}

// Concrete inputs of a node, counting `extra` as connected (so the next grow-slot exists).
function inputsOf(node, def, extra) {
  const connected = new Set(edges.value.filter((e) => e.target === node.id).map((e) => e.targetHandle))
  if (extra) connected.add(extra)
  return nodeInputs(def, node.data, connected)
}

// Vue Flow runs this for every edge it loads, not only ones the user drags. Only reject
// connections we can prove are wrong; if a node's definition isn't known (not connected yet,
// or a missing custom node) keep the edge rather than silently deleting it.
function isValidConnection(conn) {
  if (conn.source === conn.target) return false
  const src = findNode(conn.source)
  const tgt = findNode(conn.target)
  if (!defs.value[src?.data.classType] || !defs.value[tgt?.data.classType]) return true
  const { out, input } = socketTypes(conn)
  if (!out || !input) return true
  return typesCompatible(out.type, input.type)
}

onConnect((conn) => {
  const { out } = socketTypes(conn)
  // An input accepts a single link: replace whatever was there.
  removeEdges(edges.value.filter((e) => e.target === conn.target && e.targetHandle === conn.targetHandle))
  addEdges(makeEdge(conn.source, outIndex(conn.sourceHandle), conn.target, conn.targetHandle, out?.type ?? '*'))
})

// ---------------------------------------------------------------- adding nodes

function addNodeOfType(classType, position) {
  const def = defs.value[classType]
  if (!def) return
  const id = nextId(nodes.value)
  addNodes(makeNode(def, id, position))
  return String(id)
}

function viewportCenter() {
  const rect = wrapper.value.getBoundingClientRect()
  return project({ x: rect.width / 2 - 150, y: rect.height / 2 - 100 })
}

function flowPointFromEvent(ev) {
  const rect = wrapper.value.getBoundingClientRect()
  return project({ x: ev.clientX - rect.left, y: ev.clientY - rect.top })
}

function onDrop(ev) {
  const classType = ev.dataTransfer.getData('application/x-comfy-node')
  if (classType) {
    addNodeOfType(classType, flowPointFromEvent(ev))
    return
  }
  const file = ev.dataTransfer.files?.[0]
  if (file) loadFile(file)
}

function onDblClick(ev) {
  if (!ev.target.classList?.contains('vue-flow__pane')) return
  const rect = wrapper.value.getBoundingClientRect()
  quickAdd.value = { x: ev.clientX - rect.left, y: ev.clientY - rect.top, flow: flowPointFromEvent(ev) }
}

function pickQuickAdd(classType) {
  addNodeOfType(classType, quickAdd.value.flow)
  quickAdd.value = null
}

// ---------------------------------------------------------------- graph load/save

function serialize() {
  const obj = toObject()
  return {
    format: FORMAT,
    version: 1,
    nodes: obj.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data })),
    edges: obj.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      data: e.data,
    })),
    viewport: obj.viewport,
  }
}

function restyle(edge) {
  return { ...edge, style: { stroke: typeColor(edge.data?.type), color: typeColor(edge.data?.type), strokeWidth: 2.25 } }
}

async function applyGraph({ nodes: ns, edges: es, viewport }, { fit = !viewport, relayout = false } = {}) {
  state.nodeOutputs = {}
  state.nodeErrors = {}
  state.executedNodes = new Set()
  setEdges([])
  setNodes(ns)
  await nextTick()
  setEdges(es.map(restyle))
  hydrateAll()
  if (viewport) setViewport(viewport)
  if (relayout) {
    // Positions were estimated; re-arrange once nodes have been measured.
    setTimeout(arrange, 80)
  } else if (fit) {
    await nextTick()
    setTimeout(() => fitView({ padding: 0.15 }), 50)
  }
}

function loadDefault() {
  if (!state.defsLoaded) {
    toast('Connect to a ComfyUI server first.', 'warn')
    return
  }
  const missing = ['CheckpointLoaderSimple', 'KSampler', 'SaveImage'].filter((t) => !defs.value[t])
  if (missing.length) toast(`Server is missing core nodes: ${missing.join(', ')}`, 'warn')
  applyGraph(fromApiPrompt(defaultPrompt(defs.value), defs.value), { relayout: true })
}

function clearGraph() {
  if (nodes.value.length && !confirm('Remove all nodes?')) return
  applyGraph({ nodes: [], edges: [] }, { fit: false })
}

async function loadObject(obj, name = 'file') {
  if (obj?.format === FORMAT) {
    await applyGraph(obj)
  } else if (isUiWorkflow(obj)) {
    const res = fromUiWorkflow(obj, defs.value)
    // ComfyUI positions assume its own, smaller nodes; re-arrange so nothing overlaps.
    await applyGraph(res, { relayout: true })
    for (const w of res.warnings.slice(0, 4)) toast(w, 'warn', 8000)
  } else if (isApiPrompt(obj)) {
    await applyGraph(fromApiPrompt(obj, defs.value), { relayout: true })
  } else {
    throw new Error('Unrecognized workflow format')
  }
  toast(`Loaded ${name}`, 'success', 2500)
}

async function loadFile(file) {
  try {
    if (file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')) {
      const meta = await readPngMetadata(file)
      const raw = meta?.workflow || meta?.prompt
      if (!raw) throw new Error('No ComfyUI workflow found in this PNG')
      await loadObject(JSON.parse(raw), file.name)
    } else {
      await loadObject(JSON.parse(await file.text()), file.name)
    }
  } catch (e) {
    toast(`Could not load ${file.name}: ${e.message}`, 'error')
  }
}

function onFilePicked(ev) {
  const file = ev.target.files?.[0]
  ev.target.value = ''
  if (file) loadFile(file)
}

function download(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function saveWorkflow() {
  download(serialize(), 'workflow.json')
}

function exportApi() {
  try {
    download(toPrompt(nodes.value, edges.value, defs.value), 'workflow_api.json')
  } catch (e) {
    toast(e.message, 'error', 8000)
  }
}

function arrange() {
  const pos = layout(nodes.value, edges.value, {
    heightOf: (n) => findNode(n.id)?.dimensions?.height || 200,
    widthOf: (n) => findNode(n.id)?.dimensions?.width || 340,
  })
  setNodes(nodes.value.map((n) => ({ ...n, position: pos[n.id] ?? n.position })))
  setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 50)
}

// When node definitions (re)load, fill in nodes that were added or imported before the server knew them.
function hydrateAll() {
  for (const n of nodes.value) hydrateNode(n, defs.value)
}
watch(defs, hydrateAll)

// Lines flowing into the node that is executing animate.
watch(
  () => state.running?.nodeId,
  (running) => {
    for (const e of edges.value) {
      const on = !!running && e.target === running
      if (e.animated !== on) e.animated = on
    }
  },
)

// Autosave
let saveTimer = null
watch(
  [nodes, edges],
  () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      // A guest is editing the host's graph; don't overwrite their own saved canvas with it.
      if (collab.role === 'guest') return
      try {
        localStorage.setItem(GRAPH_KEY, JSON.stringify(serialize()))
      } catch {
        /* storage full/unavailable */
      }
    }, 600)
  },
  { deep: true },
)

// ---------------------------------------------------------------- queue

async function runQueue() {
  if (queueing.value) return
  if (collab.role === 'guest') {
    // Runs happen on the host's machine; send the request there.
    // Build the prompts here (with this guest's seeds) and let the host run exactly these.
    let prompts
    try {
      prompts = buildPrompts(Math.max(1, batch.value | 0))
    } catch (e) {
      toast(e.message, 'error', 10000)
      return
    }
    queueing.value = true
    try {
      const res = await requestQueue(prompts.length, prompts)
      if (res.ok) toast(`Queued on the host (${res.count} prompt${res.count > 1 ? 's' : ''})`, 'success', 2500)
      else toast(`On the host: ${res.error}`, 'error', 10000)
    } finally {
      queueing.value = false
    }
    return
  }
  const res = await queueOnHost(Math.max(1, batch.value | 0))
  if (res.ok) toast(res.count > 1 ? `Queued ${res.count} prompts` : 'Prompt queued', 'success', 2000)
  else {
    toast(res.error, 'error', 10000)
    if (/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)'? not in /i.test(res.error)) {
      toastAction('Some models are missing on your server.', 'Open Models', () => (showModels.value = true))
    }
  }
}

// API prompts for `count` runs, applying seed "control after generate" between them.
function buildPrompts(count) {
  const prompts = []
  for (let i = 0; i < count; i++) {
    prompts.push(toPrompt(nodes.value, edges.value, defs.value))
    applySeedControls()
  }
  return prompts
}

// Queue prompts a guest already built (their seeds), on this machine's ComfyUI.
async function queuePrompts(prompts) {
  if (state.connection !== 'connected') return { ok: false, error: 'Not connected to a ComfyUI server.' }
  try {
    for (const p of prompts) await queuePrompt(p, serialize())
    return { ok: true, count: prompts.length }
  } catch (e) {
    return { ok: false, error: `Queue failed: ${e.message}` }
  }
}

// Queue the current graph on this machine's ComfyUI. Used by the local Queue button and,
// when hosting, for runs requested by guests. Returns { ok, count } or { ok: false, error }.
async function queueOnHost(count = 1) {
  if (state.connection !== 'connected') return { ok: false, error: 'Not connected to a ComfyUI server.' }
  if (queueing.value && collab.role !== 'host') return { ok: false, error: 'Already queueing.' }
  queueing.value = true
  try {
    for (let i = 0; i < count; i++) {
      const prompt = toPrompt(nodes.value, edges.value, defs.value)
      await queuePrompt(prompt, serialize())
      applySeedControls()
    }
    return { ok: true, count }
  } catch (e) {
    return { ok: false, error: e instanceof PromptBuildError ? e.message : `Queue failed: ${e.message}` }
  } finally {
    queueing.value = false
  }
}

function applySeedControls() {
  for (const n of nodes.value) {
    const def = defs.value[n.data.classType]
    if (!def) continue
    for (const input of inputsOf(n, def)) {
      if (!input.seedControl) continue
      const mode = n.data.control?.[input.name]
      if (mode && mode !== 'fixed') n.data.widgets[input.name] = nextSeed(Number(n.data.widgets[input.name]) || 0, mode, input)
    }
  }
}

// ---------------------------------------------------------------- clipboard + keys

let clipboard = null

function copySelection() {
  const sel = getSelectedNodes.value
  if (!sel.length) return
  const ids = new Set(sel.map((n) => n.id))
  clipboard = {
    nodes: sel.map((n) => ({ id: n.id, position: { ...n.position }, data: JSON.parse(JSON.stringify(n.data)) })),
    edges: edges.value.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => ({ ...e })),
  }
}

function paste() {
  if (!clipboard) return
  let id = nextId(nodes.value)
  const map = new Map()
  const newNodes = clipboard.nodes.map((n) => {
    const nid = String(id)
    id += idSpace.stride
    map.set(n.id, nid)
    return { id: nid, type: 'comfy', position: { x: n.position.x + 40, y: n.position.y + 40 }, data: JSON.parse(JSON.stringify(n.data)) }
  })
  removeSelectedElements()
  addNodes(newNodes)
  addEdges(
    clipboard.edges.map((e) => makeEdge(map.get(e.source), outIndex(e.sourceHandle), map.get(e.target), e.targetHandle, e.data?.type)),
  )
  nextTick(() => addSelectedNodes(newNodes.map((n) => findNode(n.id)).filter(Boolean)))
  clipboard.nodes.forEach((n) => (n.position = { x: n.position.x + 40, y: n.position.y + 40 }))
}

function onKeydown(ev) {
  const mod = ev.metaKey || ev.ctrlKey
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable
  if (mod && ev.key === 'Enter') {
    ev.preventDefault()
    runQueue()
  } else if (mod && ev.key.toLowerCase() === 's') {
    ev.preventDefault()
    saveWorkflow()
  } else if (mod && ev.key.toLowerCase() === 'o') {
    ev.preventDefault()
    fileInput.value?.click()
  } else if (typing) {
    return
  } else if (mod && ev.key.toLowerCase() === 'c') {
    copySelection()
  } else if (mod && ev.key.toLowerCase() === 'v') {
    paste()
  } else if (ev.key === 'Escape') {
    quickAdd.value = null
  }
}

// ---------------------------------------------------------------- collaboration

initCollab({ nodes, edges, findNode, findEdge, addNodes, removeNodes, addEdges, removeEdges, restyle, serialize, applyGraph, queueOnHost, queuePrompts })

function onCanvasMove(ev) {
  if (collab.peers.length > 1) sendCursor(flowPointFromEvent(ev))
}

// ---------------------------------------------------------------- startup

async function doConnect() {
  showSettings.value = false
  const ok = await connect(serverDraft.value)
  if (!ok) toast(state.connectionError, 'error', 10000)
  return ok
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  let saved = null
  try {
    saved = JSON.parse(localStorage.getItem(GRAPH_KEY))
  } catch {
    /* ignore */
  }
  // Fetch node definitions first so the restored graph renders fully on the first pass.
  const ok = await doConnect()
  if (saved?.nodes?.length) await applyGraph(saved)
  else if (ok) loadDefault()
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

const modKey = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl'
const statusColor = {
  connected: 'bg-success',
  connecting: 'bg-warning animate-pulse',
  error: 'bg-destructive',
  disconnected: 'bg-muted-foreground',
  session: 'bg-primary',
}
</script>


<template>
  <TooltipProvider :delay-duration="400">
    <div class="app-grid bg-background text-foreground" :class="{ 'lib-open': showLibrary }">
      <!-- Toolbar -->
      <header class="flex min-w-0 items-center gap-1.5 border-b bg-sidebar px-2 [grid-area:bar]">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button variant="ghost" size="icon-sm" @click="showLibrary = !showLibrary"><PanelLeft /></Button>
          </TooltipTrigger>
          <TooltipContent>Node library</TooltipContent>
        </Tooltip>

        <div class="mr-1 hidden items-center gap-2 sm:flex">
          <div class="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Workflow class="size-3.5" />
          </div>
          <h1 class="text-sm font-semibold tracking-tight whitespace-nowrap">Comfy UI Web</h1>
        </div>

        <Separator orientation="vertical" class="mx-1 h-5! hidden sm:block" />

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm">Workflow <ChevronDown class="text-muted-foreground" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-60">
            <DropdownMenuItem @select="fileInput.click()">
              <FolderOpen /> Open…
              <DropdownMenuShortcut>{{ modKey }}O</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem @select="saveWorkflow">
              <Save /> Save workflow
              <DropdownMenuShortcut>{{ modKey }}S</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem @select="exportApi"><FileJson /> Export API prompt</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="loadDefault"><Sparkles /> Load default workflow</DropdownMenuItem>
            <DropdownMenuItem @select="arrange"><LayoutGrid /> Auto-arrange</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" @select="clearGraph"><Trash2 /> Clear canvas</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input ref="fileInput" type="file" accept=".json,application/json,image/png" hidden @change="onFilePicked" />

        <Tooltip>
          <TooltipTrigger as-child>
            <Button variant="ghost" size="icon-sm" class="hidden sm:inline-flex" @click="arrange"><LayoutGrid /></Button>
          </TooltipTrigger>
          <TooltipContent>Auto-arrange nodes</TooltipContent>
        </Tooltip>

        <span class="flex-1" />

        <Tooltip>
          <TooltipTrigger as-child>
            <Button variant="outline" size="sm" class="px-2" @click="showModels = true">
              <HardDrive />
              <span class="hidden lg:inline">Models</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Download and manage models</TooltipContent>
        </Tooltip>
        <CollabMenu />

        <Popover v-model:open="showSettings">
          <PopoverTrigger as-child>
            <Button variant="outline" size="sm" class="max-w-56 min-w-0" :title="state.connectionError || state.connection">
              <span :class="cn('size-2 shrink-0 rounded-full', statusColor[state.connection])" />
              <span class="truncate">{{ state.connection === 'session' ? "Host's server" : state.serverUrl || 'Local proxy' }}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" class="w-80">
            <form class="grid gap-3" @submit.prevent="doConnect">
              <div class="flex items-center gap-2">
                <Server class="size-4 text-muted-foreground" />
                <h3 class="text-sm font-medium">ComfyUI server</h3>
                <span class="flex-1" />
                <span class="text-xs capitalize text-muted-foreground">{{ state.connection }}</span>
              </div>
              <div class="grid gap-1.5">
                <Label for="server-url">Server URL</Label>
                <Input id="server-url" v-model="serverDraft" placeholder="http://127.0.0.1:8188" />
                <p class="text-xs text-muted-foreground">
                  Leave blank to use this site's <code>/api</code> proxy. Direct URLs need ComfyUI started with
                  <code>--enable-cors-header</code>.
                </p>
              </div>
              <p v-if="state.connectionError" class="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
                {{ state.connectionError }}
              </p>
              <div class="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" @click="showSettings = false">Cancel</Button>
                <Button type="submit" size="sm" :disabled="collab.role === 'guest'" :title="collab.role === 'guest' ? 'Leave the session to use your own server' : ''">Connect</Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>

        <div class="flex items-center">
          <Input
            v-model.number="batch"
            type="number"
            min="1"
            max="100"
            title="Batch count"
            class="h-8 w-14 rounded-r-none border-r-0 px-2 text-center tabular-nums"
          />
          <Tooltip>
            <TooltipTrigger as-child>
              <Button class="rounded-l-none" :disabled="queueing || (state.connection !== 'connected' && collab.role !== 'guest')" @click="runQueue">
                <Loader2 v-if="queueing" class="animate-spin" />
                <Play v-else />
                <span class="hidden sm:inline">Queue</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Queue prompt <KbdGroup><Kbd>{{ modKey }}</Kbd><Kbd>Enter</Kbd></KbdGroup>
            </TooltipContent>
          </Tooltip>
        </div>

        <Tooltip>
          <TooltipTrigger as-child>
            <Button variant="ghost" size="icon-sm" @click="showOutputs = !showOutputs"><PanelRight /></Button>
          </TooltipTrigger>
          <TooltipContent>Results panel</TooltipContent>
        </Tooltip>
      </header>

      <!-- Node library -->
      <aside
        v-show="showLibrary"
        class="fixed top-12 bottom-0 left-0 z-30 flex w-[min(300px,86vw)] flex-col overflow-hidden border-r bg-sidebar shadow-2xl min-[901px]:static min-[901px]:w-auto min-[901px]:shadow-none [grid-area:lib]"
      >
        <NodeSearch @pick="(t) => (addNodeOfType(t, viewportCenter()), narrow && (showLibrary = false))" />
        <p class="border-t px-3 py-2 text-xs text-muted-foreground">Drag nodes onto the canvas, or double-click it to search.</p>
      </aside>

      <!-- Canvas -->
      <main ref="wrapper" class="relative min-h-0 min-w-0 [grid-area:canvas]" @dragover.prevent @drop.prevent="onDrop" @dblclick="onDblClick" @mousemove="onCanvasMove">
        <VueFlow
          :id="FLOW_ID"
          :is-valid-connection="isValidConnection"
          :zoom-on-double-click="false"
          :delete-key-code="['Delete', 'Backspace']"
          :min-zoom="0.1"
          :max-zoom="2.5"
          :connection-radius="24"
          :default-viewport="{ x: 40, y: 40, zoom: 0.8 }"
          multi-selection-key-code="Shift"
          class="flow-canvas size-full"
        >
          <template #node-comfy="props">
            <ComfyNode v-bind="props" />
          </template>
          <Background pattern-color="oklch(1 0 0 / 0.09)" :gap="26" :size="1.4" />
          <Controls position="bottom-left" />
          <MiniMap pannable zoomable position="bottom-right" mask-color="rgb(0 0 0 / 0.55)" node-color="var(--muted)" class="hidden! md:block!" />
        </VueFlow>

        <div v-if="!nodes.length" class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          <template v-if="state.connection === 'connecting'">
            <Loader2 class="size-5 animate-spin" />
            <p>Connecting to ComfyUI…</p>
          </template>
          <template v-else-if="state.defsLoaded">
            <p>The canvas is empty.</p>
            <Button class="pointer-events-auto" @click="loadDefault"><Sparkles /> Load default workflow</Button>
          </template>
          <template v-else>
            <p>Not connected to a ComfyUI server.</p>
            <Button class="pointer-events-auto" variant="outline" @click="showSettings = true"><Server /> Server settings</Button>
          </template>
        </div>

        <CursorLayer v-if="collab.peers.length > 1" />

        <template v-if="quickAdd">
          <div class="absolute inset-0 z-39" @click="quickAdd = null" />
          <div class="absolute z-40" :style="{ left: `${quickAdd.x}px`, top: `${quickAdd.y}px` }" @dblclick.stop>
            <NodeSearch popup autofocus @pick="pickQuickAdd" @close="quickAdd = null" />
          </div>
        </template>
      </main>

      <div
        v-if="narrow && (showLibrary || showOutputs)"
        class="fixed inset-x-0 top-12 bottom-0 z-20 bg-black/40"
        @click="showLibrary = showOutputs = false"
      />

      <!-- Outputs -->
      <OutputPanel
        v-show="showOutputs"
        class="fixed top-12 right-0 bottom-0 z-30 w-[min(320px,86vw)] shadow-2xl min-[901px]:static min-[901px]:w-80 min-[901px]:shadow-none [grid-area:out]"
      />
    </div>
    <Toaster position="bottom-center" theme="dark" rich-colors close-button />
    <PwaPrompt />
    <ModelManager v-model:open="showModels" />
  </TooltipProvider>
</template>

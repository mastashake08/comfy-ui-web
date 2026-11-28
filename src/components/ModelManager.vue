<script setup>
import { computed, ref, watch } from 'vue'
import { useVueFlow } from '@vue-flow/core'
import { HardDrive, Download, CheckCircle2, AlertTriangle, Loader2, RefreshCw, Search, Link, FolderOpen, ExternalLink } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { ScrollArea } from '@/components/ui/scroll-area'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { state, toast } from '@/lib/store.js'
import { collab } from '@/lib/collab.js'
import {
  models,
  checkManager,
  loadInstalled,
  ensureHfIndex,
  workflowModels,
  installModel,
  filenameFromUrl,
  formatBytes,
} from '@/lib/models.js'

const open = defineModel('open', { type: Boolean, default: false })
const { nodes, edges } = useVueFlow('comfy-graph')

const tab = ref('workflow')
const loading = ref(false)
const filter = ref('')
const choice = ref({}) // key -> chosen source index
const folderOverride = ref({}) // key -> folder
const urlForm = ref({ url: '', filename: '', folder: '' })

const needed = computed(() => workflowModels(nodes.value, edges.value))
const missing = computed(() => needed.value.filter((m) => !m.installed))
const taskFor = (filename) => Object.values(models.tasks).filter((t) => t.filename === filename).at(-1)
const activeTasks = computed(() => Object.values(models.tasks).filter((t) => t.status === 'queued' || t.status === 'downloading'))
const totalMissing = computed(() => missing.value.reduce((s, m) => s + (source(m)?.size || 0), 0))

const installedFiltered = computed(() => {
  const q = filter.value.toLowerCase()
  return Object.entries(models.installed)
    .map(([folder, files]) => [folder, q ? files.filter((f) => f.toLowerCase().includes(q)) : files])
    .filter(([, files]) => files.length)
})

function source(m) {
  return m.sources[choice.value[m.key] ?? 0]
}
function folderOf(m) {
  return folderOverride.value[m.key] ?? m.folder ?? ''
}

async function refresh() {
  if (state.connection !== 'connected') return
  loading.value = true
  try {
    await Promise.all([checkManager(), loadInstalled()])
    if (missing.value.length) await ensureHfIndex()
  } catch (e) {
    toast(`Could not load models: ${e.message}`, 'error')
  } finally {
    loading.value = false
  }
}

watch(open, (o) => o && refresh())
watch(() => missing.value.length, (n) => open.value && n && !models.hfIndex && !models.indexing && ensureHfIndex())

async function download(m) {
  const src = source(m)
  if (!src) return
  try {
    await installModel({ url: src.url, filename: m.filename, folder: folderOf(m), size: src.size })
  } catch (e) {
    toast(`Could not start download: ${e.message}`, 'error', 8000)
  }
}

async function downloadAll() {
  for (const m of missing.value) {
    const t = taskFor(m.filename)
    if (source(m) && folderOf(m) && !(t && ['queued', 'downloading'].includes(t.status))) await download(m)
  }
}

watch(
  () => urlForm.value.url,
  (u) => {
    const name = filenameFromUrl(u)
    if (name) urlForm.value.filename = name
    const hinted = u.match(/\/(checkpoints|diffusion_models|text_encoders|vae|loras|controlnet|clip_vision|upscale_models|embeddings)\//)?.[1]
    if (hinted) urlForm.value.folder = hinted
  },
)

async function downloadUrl() {
  try {
    await installModel({ ...urlForm.value })
    toast(`Downloading ${urlForm.value.filename}`, 'info', 3000)
    urlForm.value = { url: '', filename: '', folder: urlForm.value.folder }
  } catch (e) {
    toast(e.message, 'error', 8000)
  }
}

function elapsed(t) {
  const s = Math.round((Date.now() - t.started) / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}
// Re-render elapsed times while something is downloading.
const tick = ref(0)
setInterval(() => activeTasks.value.length && tick.value++, 1000)
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="flex max-h-[88vh] flex-col gap-3 sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2"><HardDrive class="size-4" /> Models</DialogTitle>
        <DialogDescription>
          Download what this workflow needs straight to your ComfyUI server's model folders.
        </DialogDescription>
      </DialogHeader>

      <div v-if="collab.role === 'guest'" class="rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
        Models live on the host's computer. Ask the session host to download them from their Models window.
      </div>
      <div v-else-if="state.connection !== 'connected'" class="rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
        Connect to your ComfyUI server first.
      </div>
      <template v-else>
        <div v-if="models.managerAvailable === false" class="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
          <AlertTriangle class="size-4 shrink-0 text-warning" />
          <span>
            Downloads need ComfyUI-Manager. In Comfy Desktop it's on by default; for a standalone install start ComfyUI with
            <code>--enable-manager</code>. You can still see what's installed.
          </span>
        </div>

        <Tabs v-model="tab" class="flex min-h-0 flex-1 flex-col">
          <div class="flex items-center gap-2">
            <TabsList>
              <TabsTrigger value="workflow">
                This workflow
                <Badge v-if="missing.length" variant="destructive" class="ml-1 tabular-nums">{{ missing.length }}</Badge>
              </TabsTrigger>
              <TabsTrigger value="installed">Installed</TabsTrigger>
              <TabsTrigger value="url">Add by URL</TabsTrigger>
            </TabsList>
            <span class="flex-1" />
            <Button variant="ghost" size="icon-sm" title="Refresh" :disabled="loading" @click="refresh">
              <RefreshCw :class="loading && 'animate-spin'" />
            </Button>
          </div>

          <!-- What the current graph uses -->
          <TabsContent value="workflow" class="mt-3 flex min-h-0 flex-1 flex-col gap-3">
            <div v-if="missing.length" class="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm">
              <AlertTriangle class="size-4 text-warning" />
              <span class="flex-1">
                {{ missing.length }} model{{ missing.length > 1 ? 's' : '' }} missing
                <span v-if="totalMissing" class="text-muted-foreground">· {{ formatBytes(totalMissing) }} total</span>
              </span>
              <Button size="sm" :disabled="!models.managerAvailable" @click="downloadAll"><Download /> Download all</Button>
            </div>
            <p v-else-if="needed.length" class="flex items-center gap-2 text-sm text-success">
              <CheckCircle2 class="size-4" /> Every model this workflow uses is installed.
            </p>
            <p v-else class="text-sm text-muted-foreground">This workflow doesn't load any model files.</p>
            <p v-if="models.indexing" class="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 class="size-3.5 animate-spin" /> Searching Comfy-Org's Hugging Face repositories for download links…
            </p>
            <p v-if="models.indexError" class="text-xs text-destructive">{{ models.indexError }}</p>

            <ScrollArea class="min-h-0 flex-1">
              <ul class="grid gap-2 pr-3">
                <li v-for="m in needed" :key="m.key" class="rounded-lg border bg-card p-3">
                  <div class="flex items-start gap-2">
                    <CheckCircle2 v-if="m.installed" class="mt-0.5 size-4 shrink-0 text-success" />
                    <AlertTriangle v-else class="mt-0.5 size-4 shrink-0 text-warning" />
                    <div class="min-w-0 flex-1">
                      <div class="truncate font-mono text-[13px]" :title="m.subpath">{{ m.filename }}</div>
                      <div class="truncate text-xs text-muted-foreground">
                        Used by {{ m.nodes.map((n) => `${n.title} #${n.id}`).join(', ') }}
                      </div>
                    </div>
                    <Badge v-if="m.installed" variant="secondary">installed</Badge>
                  </div>

                  <div v-if="!m.installed" class="mt-2.5 grid gap-2 pl-6">
                    <template v-if="m.sources.length">
                      <div class="flex flex-wrap items-center gap-2 text-xs">
                        <span class="text-muted-foreground">From</span>
                        <NativeSelect
                          v-if="m.sources.length > 1"
                          size="sm"
                          class="min-w-0 flex-1 [&_select]:text-xs"
                          :model-value="String(choice[m.key] ?? 0)"
                          @update:model-value="(v) => (choice[m.key] = Number(v))"
                        >
                          <NativeSelectOption v-for="(s, i) in m.sources" :key="s.url" :value="String(i)">
                            {{ s.repo || s.from }} {{ s.size ? `· ${formatBytes(s.size)}` : '' }}
                          </NativeSelectOption>
                        </NativeSelect>
                        <a v-else :href="source(m).url" target="_blank" rel="noopener" class="flex min-w-0 items-center gap-1 truncate text-primary hover:underline">
                          {{ source(m).repo || source(m).url }} <ExternalLink class="size-3 shrink-0" />
                        </a>
                        <span v-if="m.sources.length === 1 && source(m).size" class="text-muted-foreground">· {{ formatBytes(source(m).size) }}</span>
                      </div>
                      <div class="flex flex-wrap items-center gap-2 text-xs">
                        <FolderOpen class="size-3.5 text-muted-foreground" />
                        <span class="text-muted-foreground">into</span>
                        <NativeSelect
                          size="sm"
                          class="w-44 [&_select]:text-xs"
                          :model-value="folderOf(m)"
                          @update:model-value="(v) => (folderOverride[m.key] = v)"
                        >
                          <NativeSelectOption value="" disabled>Choose folder…</NativeSelectOption>
                          <NativeSelectOption v-for="f in models.folders" :key="f" :value="f">{{ f }}</NativeSelectOption>
                        </NativeSelect>
                        <span class="flex-1" />
                        <template v-if="taskFor(m.filename)?.status === 'queued' || taskFor(m.filename)?.status === 'downloading'">
                          <span class="flex items-center gap-1.5 text-muted-foreground">
                            <Loader2 class="size-3.5 animate-spin" />
                            {{ taskFor(m.filename).status === 'queued' ? 'Queued' : 'Downloading' }}
                            <template v-if="tick >= 0">· {{ elapsed(taskFor(m.filename)) }}</template>
                          </span>
                        </template>
                        <Button v-else size="xs" :disabled="!models.managerAvailable || !folderOf(m)" @click="download(m)">
                          <Download /> {{ taskFor(m.filename)?.status === 'failed' ? 'Retry' : 'Download' }}
                        </Button>
                      </div>
                      <p v-if="taskFor(m.filename)?.status === 'failed'" class="rounded-md bg-destructive/10 px-2 py-1.5 text-xs leading-relaxed text-destructive">
                        {{ taskFor(m.filename).message }}
                        <a :href="source(m).url" class="ml-1 underline" target="_blank" rel="noopener">Direct download link</a>
                      </p>
                    </template>
                    <p v-else-if="!models.indexing" class="text-xs text-muted-foreground">
                      No download link found automatically.
                      <button class="text-primary hover:underline" @click="(urlForm = { url: '', filename: m.filename, folder: m.folder || '' }), (tab = 'url')">
                        Add one by URL
                      </button>
                      or
                      <a class="text-primary hover:underline" :href="`https://huggingface.co/search/full-text?q=${encodeURIComponent(m.filename)}`" target="_blank" rel="noopener">search Hugging Face</a>.
                    </p>
                  </div>
                </li>
              </ul>
            </ScrollArea>
          </TabsContent>

          <!-- Everything on the server -->
          <TabsContent value="installed" class="mt-3 flex min-h-0 flex-1 flex-col gap-3">
            <div class="relative">
              <Search class="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input v-model="filter" placeholder="Filter models…" class="pl-8" />
            </div>
            <ScrollArea class="min-h-0 flex-1">
              <div class="grid gap-3 pr-3">
                <section v-for="[folder, files] in installedFiltered" :key="folder">
                  <h4 class="mb-1 flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {{ folder }} <Badge variant="secondary" class="tabular-nums">{{ files.length }}</Badge>
                  </h4>
                  <ul class="grid gap-0.5">
                    <li v-for="f in files" :key="f" class="truncate rounded-md px-2 py-1 font-mono text-xs hover:bg-muted" :title="f">{{ f }}</li>
                  </ul>
                </section>
                <p v-if="!installedFiltered.length" class="py-8 text-center text-sm text-muted-foreground">No models found.</p>
              </div>
            </ScrollArea>
          </TabsContent>

          <!-- Any URL -->
          <TabsContent value="url" class="mt-3">
            <form class="grid gap-3" @submit.prevent="downloadUrl">
              <div class="grid gap-1.5">
                <Label for="m-url">Download URL</Label>
                <Input id="m-url" v-model="urlForm.url" placeholder="https://huggingface.co/…/resolve/main/model.safetensors" />
                <p class="text-xs text-muted-foreground">
                  Hugging Face and GitHub links download directly. Use the file's “resolve” link on Hugging Face, not the page link.
                </p>
              </div>
              <div class="grid grid-cols-[1fr_12rem] gap-3">
                <div class="grid gap-1.5">
                  <Label for="m-name">Save as</Label>
                  <Input id="m-name" v-model="urlForm.filename" placeholder="model.safetensors" class="font-mono text-xs" />
                </div>
                <div class="grid gap-1.5">
                  <Label>Folder</Label>
                  <NativeSelect v-model="urlForm.folder" class="w-full">
                    <NativeSelectOption value="" disabled>Choose…</NativeSelectOption>
                    <NativeSelectOption v-for="f in models.folders" :key="f" :value="f">{{ f }}</NativeSelectOption>
                  </NativeSelect>
                </div>
              </div>
              <div class="flex justify-end">
                <Button type="submit" :disabled="!models.managerAvailable || !urlForm.url || !urlForm.filename || !urlForm.folder">
                  <Link /> Download to server
                </Button>
              </div>
            </form>
          </TabsContent>
        </Tabs>

        <div v-if="activeTasks.length" class="flex items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" />
          {{ activeTasks.length }} download{{ activeTasks.length > 1 ? 's' : '' }} in progress on the server. You can close this window; ComfyUI keeps downloading.
        </div>
      </template>
    </DialogContent>
  </Dialog>
</template>

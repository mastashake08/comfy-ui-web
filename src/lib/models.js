// Model management: find the model files a workflow needs, locate downloads, and install them
// on the ComfyUI server through ComfyUI-Manager (v4 "glob" API, needs --enable-manager).
//
// Download sources, in order: links embedded in the workflow (node.properties.models, as in the
// official templates) → an index of Comfy-Org's Hugging Face repos → a URL the user pastes.

import { reactive } from 'vue'
import { client, state, defs, refreshDefs, onServerMessage, toast } from './store.js'
import { expandInputs } from './nodeDefs.js'

export const MODEL_EXT = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf|onnx)$/i

// Manager's accepted `type` values for the standard folders (see Manager's model_dir_name_map).
const FOLDER_TO_TYPE = {
  checkpoints: 'checkpoints',
  diffusion_models: 'diffusion_model',
  unet: 'diffusion_model',
  text_encoders: 'text_encoders',
  clip: 'text_encoders',
  vae: 'vae',
  loras: 'lora',
  controlnet: 'controlnet',
  clip_vision: 'clip_vision',
  upscale_models: 'upscale',
  embeddings: 'embeddings',
  gligen: 'gligen',
}

// Best guess of the folder a loader input reads from, when nothing better is known.
const INPUT_FOLDER_HINTS = [
  [/^ckpt_name$/, 'checkpoints'],
  [/^unet_name$/, 'diffusion_models'],
  [/^vae_name$/, 'vae'],
  [/^lora_name$/, 'loras'],
  [/^control_net_name$/, 'controlnet'],
  [/^style_model_name$/, 'style_models'],
  [/^gligen_name$/, 'gligen'],
  [/^clip_name\d?$/, 'text_encoders'],
  [/^model_name$/, 'upscale_models'],
]

export const models = reactive({
  managerAvailable: null, // null = unknown
  folders: [], // folder names known to the server
  installed: {}, // folder -> [filenames]
  tasks: {}, // ui_id -> { filename, folder, url, size, status: queued|downloading|done|failed, message, started }
  hfIndex: null, // filename -> [{ url, folder, size, repo }]
  indexing: false,
  indexError: '',
})

// ---------------------------------------------------------------- server state

export async function checkManager() {
  try {
    await client.request('/v2/manager/version')
    models.managerAvailable = true
  } catch {
    models.managerAvailable = false
  }
  return models.managerAvailable
}

export async function loadInstalled() {
  const folders = await client.request('/experiment/models')
  models.folders = folders.map((f) => f.name).sort()
  const entries = await Promise.all(
    models.folders.map(async (name) => {
      try {
        const files = await client.request(`/experiment/models/${encodeURIComponent(name)}`)
        return [name, files.map((f) => f.name).sort()]
      } catch {
        return [name, []]
      }
    }),
  )
  models.installed = Object.fromEntries(entries)
}

// ---------------------------------------------------------------- what does the workflow need?

function folderFor(node, input, values) {
  // CLIP vision loaders also call their input clip_name.
  if (/clipvision/i.test(node.data.classType) && /^clip_name/.test(input.name)) return 'clip_vision'
  // If the server lists files for this input, find the folder holding them.
  if (values?.length) {
    for (const [folder, files] of Object.entries(models.installed)) {
      if (files.length && values.every((v) => files.includes(v))) return folder
    }
  }
  return INPUT_FOLDER_HINTS.find(([re]) => re.test(input.name))?.[1] ?? null
}

// [{ key, filename, folder, nodes: [{id, title}], installed, sources: [{url, folder, size, from}] }]
export function workflowModels(nodes, edges) {
  const byFile = new Map()
  for (const node of nodes) {
    const def = defs.value[node.data.classType]
    if (!def) continue
    const linked = new Set(edges.filter((e) => e.target === node.id).map((e) => e.targetHandle))
    for (const input of expandInputs(def, node.data.widgets, linked, node.data.rows)) {
      if (input.type !== 'COMBO' || !input.widget || linked.has(input.name)) continue
      const value = node.data.widgets?.[input.name]
      if (typeof value !== 'string' || !MODEL_EXT.test(value)) continue
      const key = value
      if (!byFile.has(key)) {
        byFile.set(key, {
          key,
          filename: value.split('/').pop(),
          subpath: value,
          folder: folderFor(node, input, input.values),
          nodes: [],
          installed: (input.values ?? []).includes(value),
          sources: [],
        })
      }
      const entry = byFile.get(key)
      entry.nodes.push({ id: node.id, title: node.data.title || def.displayName })
      for (const m of node.data.models ?? []) {
        if (m?.name === entry.filename && m.url && !entry.sources.some((s) => s.url === m.url)) {
          entry.sources.push({ url: m.url, folder: m.directory || entry.folder, from: 'workflow' })
        }
      }
    }
  }
  const list = [...byFile.values()]
  for (const entry of list) {
    for (const hit of models.hfIndex?.[entry.filename] ?? []) {
      if (!entry.sources.some((s) => s.url === hit.url)) entry.sources.push({ ...hit, from: 'huggingface' })
    }
    // A Hugging Face path like split_files/clip_vision/… is the most reliable folder hint.
    const hinted = entry.sources.find((s) => s.folder)?.folder
    if (hinted && (!entry.folder || entry.folder !== hinted)) entry.folder = hinted
  }
  return list.sort((a, b) => a.installed - b.installed || a.filename.localeCompare(b.filename))
}

// ---------------------------------------------------------------- Hugging Face index

const INDEX_KEY = 'comfy-ui-web:hf-index'
const INDEX_TTL = 24 * 60 * 60 * 1000
const HF = 'https://huggingface.co'
const FOLDER_RE = /(?:^|\/)(checkpoints|diffusion_models|unet|text_encoders|clip|vae|loras|controlnet|clip_vision|upscale_models|embeddings|style_models|audio_encoders|model_patches|latent_upscale_models)\//

export async function ensureHfIndex({ force = false } = {}) {
  if (models.hfIndex && !force) return models.hfIndex
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(INDEX_KEY))
      if (cached && Date.now() - cached.t < INDEX_TTL) return (models.hfIndex = cached.index)
    } catch {
      /* ignore */
    }
  }
  models.indexing = true
  models.indexError = ''
  try {
    const repos = []
    let next = `${HF}/api/models?author=Comfy-Org&limit=100`
    for (let page = 0; next && page < 10; page++) {
      const res = await fetch(next)
      repos.push(...(await res.json()))
      next = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
    }
    const index = {}
    const queue = repos.map((r) => r.id)
    const worker = async () => {
      while (queue.length) {
        const repo = queue.shift()
        try {
          const res = await fetch(`${HF}/api/models/${repo}/tree/main?recursive=true`)
          if (!res.ok) continue
          for (const f of await res.json()) {
            if (f.type !== 'file' || !MODEL_EXT.test(f.path)) continue
            const filename = f.path.split('/').pop()
            const folder = f.path.match(FOLDER_RE)?.[1]?.replace(/^unet$/, 'diffusion_models').replace(/^clip$/, 'text_encoders')
            ;(index[filename] ??= []).push({
              url: `${HF}/${repo}/resolve/main/${f.path.split('/').map(encodeURIComponent).join('/')}`,
              folder,
              size: f.lfs?.size ?? f.size,
              repo,
            })
          }
        } catch {
          /* skip repo */
        }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    models.hfIndex = index
    try {
      localStorage.setItem(INDEX_KEY, JSON.stringify({ t: Date.now(), index }))
    } catch {
      /* too big for storage; keep in memory */
    }
  } catch (e) {
    models.indexError = `Could not search Hugging Face: ${e.message}`
  } finally {
    models.indexing = false
  }
  return models.hfIndex
}

// ---------------------------------------------------------------- installing

export function filenameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || '')
  } catch {
    return ''
  }
}

export async function installModel({ url, filename, folder, size }) {
  if (!/^https:\/\//.test(url)) throw new Error('Use an https:// download link.')
  if (!filename || /[\/\\:]/.test(filename)) throw new Error('Invalid file name.')
  if (!folder) throw new Error('Choose a folder for this model.')
  const uiId = `cuw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  models.tasks[uiId] = { filename, folder, url, size, status: 'queued', message: '', started: Date.now() }
  try {
    await client.request('/v2/manager/queue/install_model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: state.clientId,
        ui_id: uiId,
        name: filename,
        type: FOLDER_TO_TYPE[folder] ?? folder,
        base: '',
        save_path: FOLDER_TO_TYPE[folder] ? 'default' : folder,
        url,
        filename,
      }),
    })
    await client.request('/v2/manager/queue/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  } catch (e) {
    models.tasks[uiId] = { ...models.tasks[uiId], status: 'failed', message: e.message }
    throw e
  }
  return uiId
}

export const MANAGER_BLOCKED =
  'ComfyUI-Manager refused the download. It blocks model downloads when ComfyUI listens on the network ' +
  '(started with --listen, so Manager runs in "public" network mode). Fix it either way, then restart ComfyUI: ' +
  'turn off network listening in Comfy Desktop\'s server settings (this app and the hosted site only need 127.0.0.1), ' +
  'or set network_mode = personal_cloud in ComfyUI/user/__manager/config.ini. ' +
  'Or download the file yourself into the folder shown.'

let refreshTimer = null
onServerMessage((type, data) => {
  if (!data?.ui_id || !models.tasks[data.ui_id]) return
  const task = models.tasks[data.ui_id]
  if (type === 'cm-task-started') {
    task.status = 'downloading'
    task.started = Date.now()
  } else if (type === 'cm-task-completed') {
    const ok = data.status?.status_str ? data.status.status_str === 'success' : !/fail|error/i.test(data.result ?? '')
    task.status = ok ? 'done' : 'failed'
    const raw = data.status?.messages?.join(' ') || data.result || ''
    // Manager only says "failed" when its security policy blocks the action; explain the usual cause.
    task.message = ok ? '' : /^\s*failed\s*$/i.test(raw) || !raw ? MANAGER_BLOCKED : raw
    toast(ok ? `Downloaded ${task.filename}` : `Download failed: ${task.filename}`, ok ? 'success' : 'error', ok ? 4000 : 10000)
    // New files only show up in node dropdowns after the definitions are reloaded.
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(async () => {
      await Promise.allSettled([refreshDefs(), loadInstalled()])
    }, 500)
  }
})

export function formatBytes(n) {
  if (!n) return ''
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${u[i]}`
}

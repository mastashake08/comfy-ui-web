import { reactive, shallowRef } from 'vue'
import { toast as sonner } from 'vue-sonner'
import { ComfyClient, newClientId } from './api.js'
import { normalizeDefs } from './nodeDefs.js'

const SETTINGS_KEY = 'comfy-ui-web:settings'

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}
  } catch {
    return {}
  }
}

const saved = loadSettings()

export const state = reactive({
  serverUrl: saved.serverUrl ?? import.meta.env.VITE_DEFAULT_SERVER_URL ?? '',
  clientId: saved.clientId ?? newClientId(),
  connection: 'disconnected', // disconnected | connecting | connected | error
  connectionError: '',
  defsLoaded: false,
  queueRemaining: 0,
  running: null, // { promptId, nodeId, value, max }
  executedNodes: new Set(),
  nodeErrors: {}, // nodeId -> [messages]
  nodeOutputs: {}, // nodeId -> [{ url, filename }]
  gallery: [], // [{ url, filename, promptId, nodeId, time }]
  preview: null, // object URL of the live sampler preview
  myPrompts: new Set(),
})

export const defs = shallowRef({})
// The raw /object_info, kept so a collaboration host can hand it to guests.
export let rawObjectInfo = null

export function setObjectInfo(info) {
  rawObjectInfo = info
  defs.value = normalizeDefs(info)
  state.defsLoaded = true
}

export let client = new ComfyClient(state.serverUrl, state.clientId)

export function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ serverUrl: state.serverUrl, clientId: state.clientId }))
  } catch {
    /* storage unavailable */
  }
}

// kind: info | success | warn | error
export function toast(message, kind = 'info', duration = 5000) {
  const fn = { success: sonner.success, warn: sonner.warning, error: sonner.error }[kind] ?? sonner.info
  return fn(message, { duration })
}

export async function connect(serverUrl = state.serverUrl) {
  client.disconnect()
  state.serverUrl = serverUrl.trim()
  saveSettings()
  client = new ComfyClient(state.serverUrl, state.clientId)
  state.connection = 'connecting'
  state.connectionError = ''
  const myClient = client
  try {
    const info = await myClient.getObjectInfo()
    // Superseded while waiting (e.g. we joined a collaboration session): don't clobber it.
    if (client !== myClient || state.connection === 'session') return false
    setObjectInfo(info)
  } catch (e) {
    if (client !== myClient || state.connection === 'session') return false
    // Hosted copy with the default address: Comfy Desktop listens on 8189, standalone on 8188.
    const alt = { 'http://127.0.0.1:8188': 'http://127.0.0.1:8189', 'http://127.0.0.1:8189': 'http://127.0.0.1:8188' }[state.serverUrl]
    if (alt && !connect.triedAlt) {
      connect.triedAlt = true
      const ok = await connect(alt)
      connect.triedAlt = false
      if (ok) return true
      state.serverUrl = serverUrl.trim()
      saveSettings()
    }
    state.connection = 'error'
    state.connectionError = describeConnectError(e, state.serverUrl)
    return false
  }
  client.connect({
    open: () => {
      if (state.connection !== 'session') state.connection = 'connected'
    },
    close: () => {
      if (state.connection === 'connected') state.connection = 'connecting'
    },
    message: handleMessage,
    preview: (blob) => {
      if (state.preview) URL.revokeObjectURL(state.preview)
      state.preview = URL.createObjectURL(blob)
    },
  })
  if (state.connection !== 'session') state.connection = 'connected'
  return true
}

function describeConnectError(e, url) {
  const direct = !!url
  const hosted = location.protocol === 'https:'
  if (e?.status === 403 || (e instanceof TypeError && direct)) {
    return [
      `This page (${location.origin}) isn't allowed to talk to ComfyUI at ${url || 'this server'}.`,
      'Turn on CORS: in Comfy Desktop open Settings → Server Config and set "Enable CORS header" to *, then restart the server.',
      'Running ComfyUI yourself? Add --enable-cors-header.',
      hosted ? 'If Chrome asks to allow access to devices on your local network, choose Allow.' : '',
      'Also check the port: Comfy Desktop uses 8189, standalone ComfyUI uses 8188.',
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (e instanceof TypeError) return 'Could not reach the server. Is ComfyUI running?'
  return e.message
}

export async function refreshDefs() {
  setObjectInfo(await client.getObjectInfo())
}

// Other modules (e.g. the model manager) can listen for server websocket events.
const messageListeners = new Set()
export function onServerMessage(fn) {
  messageListeners.add(fn)
  return () => messageListeners.delete(fn)
}

function handleMessage(type, data) {
  for (const fn of messageListeners) fn(type, data)
  switch (type) {
    case 'status':
      state.queueRemaining = data?.status?.exec_info?.queue_remaining ?? 0
      break
    case 'execution_start':
      state.running = { promptId: data.prompt_id, nodeId: null, value: 0, max: 0 }
      state.executedNodes = new Set()
      state.nodeErrors = {}
      break
    case 'execution_cached':
      for (const id of data.nodes ?? []) state.executedNodes.add(String(id))
      break
    case 'executing':
      if (data.node == null) {
        finishRun()
      } else {
        if (!state.running) state.running = { promptId: data.prompt_id, nodeId: null, value: 0, max: 0 }
        if (state.running.nodeId) state.executedNodes.add(state.running.nodeId)
        state.running.nodeId = String(data.display_node ?? data.node)
        state.running.value = 0
        state.running.max = 0
      }
      break
    case 'progress':
      if (state.running) {
        state.running.nodeId = String(data.node ?? state.running.nodeId)
        state.running.value = data.value
        state.running.max = data.max
      }
      break
    case 'executed': {
      const nodeId = String(data.display_node ?? data.node)
      const images = (data.output?.images ?? []).filter((im) => im.filename)
      if (images.length) {
        const items = images.map((im) => ({
          url: client.viewUrl(im),
          filename: im.filename,
          type: im.type,
          promptId: data.prompt_id,
          nodeId,
          time: Date.now(),
        }))
        state.nodeOutputs[nodeId] = items
        state.gallery.unshift(...items)
        if (state.gallery.length > 200) state.gallery.length = 200
      }
      break
    }
    case 'execution_success':
      finishRun()
      break
    case 'execution_interrupted':
      toast('Execution interrupted', 'warn')
      finishRun()
      break
    case 'execution_error': {
      const nodeId = String(data.node_id)
      state.nodeErrors = { ...state.nodeErrors, [nodeId]: [data.exception_message] }
      toast(`${data.node_type} #${nodeId} failed: ${data.exception_message}`, 'error', 12000)
      finishRun()
      break
    }
  }
}

function finishRun() {
  if (state.running?.nodeId) state.executedNodes.add(state.running.nodeId)
  state.running = null
  if (state.preview) {
    URL.revokeObjectURL(state.preview)
    state.preview = null
  }
}

export async function queuePrompt(prompt, workflow, opts) {
  state.nodeErrors = {}
  try {
    const res = await client.queuePrompt(prompt, { extra_pnginfo: { workflow } }, opts)
    if (res?.prompt_id) state.myPrompts.add(res.prompt_id)
    return res
  } catch (e) {
    const nodeErrors = e.body?.node_errors
    if (nodeErrors && Object.keys(nodeErrors).length) {
      const map = {}
      for (const [id, info] of Object.entries(nodeErrors)) {
        map[id] = (info.errors ?? []).map((er) => (er.details ? `${er.message}: ${er.details}` : er.message))
      }
      state.nodeErrors = map
      // "Prompt outputs failed validation" alone isn't actionable; list what each node reported.
      const lines = Object.entries(nodeErrors).flatMap(([id, info]) =>
        (info.errors ?? []).map((er) => `• ${info.class_type} #${id}: ${er.details || er.message}`),
      )
      e.message = [e.message, ...lines.slice(0, 6), lines.length > 6 ? `…and ${lines.length - 6} more` : '']
        .filter(Boolean)
        .join('\n')
    }
    throw e
  }
}

// Drop our own server connection (used while joined to someone else's session).
export function disconnectServer(label = 'session') {
  client.disconnect()
  state.connection = label
  state.connectionError = ''
}


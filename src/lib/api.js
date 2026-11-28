// Thin client for the ComfyUI HTTP + websocket API.
// baseUrl '' means "same origin" (the Vite dev/preview proxy forwards /api to ComfyUI).
// A full URL (e.g. http://192.168.1.10:8188) talks to the server directly; that
// server must be started with --enable-cors-header for browsers to allow it.

export function newClientId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export class ComfyClient {
  constructor(baseUrl = '', clientId = newClientId()) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.clientId = clientId
    this.ws = null
    this.closedByUser = false
    this.reconnectTimer = null
  }

  url(path) {
    return `${this.baseUrl}/api${path}`
  }

  async request(path, options = {}) {
    const res = await fetch(this.url(path), options)
    const text = await res.text()
    let body = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    if (!res.ok) {
      const err = new Error(extractErrorMessage(body) || `${res.status} ${res.statusText}`)
      err.status = res.status
      err.body = body
      throw err
    }
    return body
  }

  getObjectInfo() {
    return this.request('/object_info')
  }

  getSystemStats() {
    return this.request('/system_stats')
  }

  queuePrompt(prompt, extraData = {}, { front = false } = {}) {
    return this.request('/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, client_id: this.clientId, extra_data: extraData, ...(front ? { front: true } : {}) }),
    })
  }

  getQueue() {
    return this.request('/queue')
  }

  getHistory(promptId) {
    return this.request(promptId ? `/history/${encodeURIComponent(promptId)}` : '/history?max_items=50')
  }

  interrupt() {
    return this.request('/interrupt', { method: 'POST' })
  }

  clearQueue() {
    return this.request('/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear: true }),
    })
  }

  deleteQueueItems(ids) {
    return this.request('/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: ids }),
    })
  }

  async uploadImage(file, { overwrite = false, subfolder = '', type = 'input' } = {}) {
    const form = new FormData()
    form.append('image', file, file.name)
    form.append('type', type)
    if (subfolder) form.append('subfolder', subfolder)
    if (overwrite) form.append('overwrite', 'true')
    return this.request('/upload/image', { method: 'POST', body: form })
  }

  viewUrl({ filename, subfolder = '', type = 'output' }) {
    const q = new URLSearchParams({ filename, subfolder, type })
    return this.url(`/view?${q}`)
  }

  wsUrl() {
    let base
    if (this.baseUrl) {
      base = this.baseUrl.replace(/^http/, 'ws')
    } else {
      base = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`
    }
    return `${base}/api/ws?clientId=${encodeURIComponent(this.clientId)}`
  }

  // handlers: { open(), close(), message(type, data), preview(blob) }
  connect(handlers) {
    this.closedByUser = false
    const open = () => {
      const ws = new WebSocket(this.wsUrl())
      ws.binaryType = 'arraybuffer'
      this.ws = ws
      ws.onopen = () => handlers.open?.()
      ws.onclose = () => {
        handlers.close?.()
        if (!this.closedByUser) this.reconnectTimer = setTimeout(open, 2000)
      }
      ws.onerror = () => ws.close()
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data)
            handlers.message?.(msg.type, msg.data)
          } catch (e) {
            console.warn('Bad websocket message', e)
          }
          return
        }
        // Binary frame: [uint32 event type][uint32 image format][image bytes]
        const view = new DataView(ev.data)
        const eventType = view.getUint32(0)
        if (eventType === 1) {
          const format = view.getUint32(4)
          const mime = format === 2 ? 'image/png' : 'image/jpeg'
          handlers.preview?.(new Blob([ev.data.slice(8)], { type: mime }))
        }
      }
    }
    open()
  }

  disconnect() {
    this.closedByUser = true
    clearTimeout(this.reconnectTimer)
    this.ws?.close()
    this.ws = null
  }
}

function extractErrorMessage(body) {
  if (!body) return ''
  if (typeof body === 'string') return body.slice(0, 300)
  const e = body.error
  if (typeof e === 'string') return e
  if (e?.message) return e.details ? `${e.message}: ${e.details}` : e.message
  return ''
}

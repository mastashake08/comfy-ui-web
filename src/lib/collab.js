// Real-time collaboration over WebRTC (PeerJS, free public signalling server).
//
// Star topology: the host owns the ComfyUI connection and relays everything. Guests receive the
// host's node definitions and graph, then exchange fine-grained graph ops. Only the host queues;
// it forwards execution state, previews and result images to guests.
//
// Wire messages ({ t: type, ... }):
//   guest -> host : hello {name} | ops {ops} | cursor {x, y} | queue {count, reqId, prompts}
//   host -> guest : welcome {self, peers, objectInfo, graph, exec}
//                   ops {ops, from} | peers {peers} | cursor {id, x, y} | exec {...}
//                   image {nodeId, promptId, filename, mime, buf} | preview {mime, buf}
//                   queued {reqId, ok, count | error} | bye

import { reactive, watch, nextTick } from 'vue'
import { Peer } from 'peerjs'
import { state, rawObjectInfo, setObjectInfo, connect, disconnectServer, toast } from './store.js'
import { idSpace } from './workflow.js'

const NAME_KEY = 'comfy-ui-web:collab-name'
const COLORS = ['#7aa2ff', '#ff7ab6', '#5fd08b', '#ffb454', '#b18cff', '#4dd4e8', '#ff6b6b', '#d4e157']
const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const STRIDE = 16 // max participants (id slots)

export const collab = reactive({
  role: 'off', // off | starting | host | joining | guest
  sessionId: '',
  self: null, // { id, name, color, slot }
  peers: [], // everyone including self
  cursors: {}, // peerId -> { x, y, t }
  error: '',
  name: loadName(),
})

let peer = null
let hostConn = null // guest: connection to host
const guests = new Map() // host: peerId -> { conn, info }
let flow = null // graph API supplied by App
let shadowNodes = new Map() // id -> { p: json, d: json }
let shadowEdges = new Map() // id -> json
let applyingRemote = false
let diffTimer = null
let stopWatchers = []

function loadName() {
  try {
    return localStorage.getItem(NAME_KEY) || ''
  } catch {
    return ''
  }
}

function saveName(name) {
  try {
    localStorage.setItem(NAME_KEY, name)
  } catch {
    /* ignore */
  }
}

function randomId(len = 10) {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

export function inviteLink(sessionId = collab.sessionId) {
  return `${location.origin}${location.pathname}#join=${sessionId}`
}

export function parseJoinCode(text) {
  const m = String(text).trim().match(/(?:#join=)?(cuw-[a-z0-9]+)/i)
  return m ? m[1] : null
}

// App passes the Vue Flow helpers we need.
export function initCollab(api) {
  flow = api
}

// ---------------------------------------------------------------- graph diff/sync

function nodeRecord(n) {
  return { p: JSON.stringify(n.position), d: JSON.stringify(n.data) }
}

function edgeRecord(e) {
  return JSON.stringify({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle, targetHandle: e.targetHandle, data: e.data })
}

function resetShadow() {
  shadowNodes = new Map(flow.nodes.value.map((n) => [n.id, nodeRecord(n)]))
  shadowEdges = new Map(flow.edges.value.map((e) => [e.id, edgeRecord(e)]))
}

function diffGraph() {
  const ops = []
  const seen = new Set()
  for (const n of flow.nodes.value) {
    seen.add(n.id)
    const rec = nodeRecord(n)
    const old = shadowNodes.get(n.id)
    if (!old) {
      ops.push({ op: 'node+', id: n.id, position: n.position, data: n.data })
    } else if (old.p !== rec.p || old.d !== rec.d) {
      const o = { op: 'node~', id: n.id }
      if (old.p !== rec.p) o.position = n.position
      if (old.d !== rec.d) o.data = n.data
      ops.push(o)
    }
    shadowNodes.set(n.id, rec)
  }
  for (const id of [...shadowNodes.keys()]) {
    if (!seen.has(id)) {
      ops.push({ op: 'node-', id })
      shadowNodes.delete(id)
    }
  }
  const seenE = new Set()
  for (const e of flow.edges.value) {
    seenE.add(e.id)
    const rec = edgeRecord(e)
    if (shadowEdges.get(e.id) !== rec) {
      ops.push({ op: 'edge+', edge: JSON.parse(rec) })
      shadowEdges.set(e.id, rec)
    }
  }
  for (const id of [...shadowEdges.keys()]) {
    if (!seenE.has(id)) {
      ops.push({ op: 'edge-', id })
      shadowEdges.delete(id)
    }
  }
  // Plain-JSON copies: reactive proxies don't serialize over the data channel.
  return JSON.parse(JSON.stringify(ops))
}

function scheduleDiff() {
  if (applyingRemote || !active()) return
  clearTimeout(diffTimer)
  diffTimer = setTimeout(() => {
    const ops = diffGraph()
    if (!ops.length) return
    if (collab.role === 'host') broadcast({ t: 'ops', ops, from: collab.self.id })
    else hostConn?.send({ t: 'ops', ops })
  }, 40)
}

// Host processes guest messages in order; a queue request must see the edits sent before it.
let hostChain = Promise.resolve()
function hostSerial(fn) {
  hostChain = hostChain.then(fn, fn)
  return hostChain
}

async function applyOps(ops) {
  applyingRemote = true
  try {
    for (const o of ops) {
      if (o.op === 'node+' || o.op === 'node~') {
        const existing = flow.findNode(o.id)
        if (existing) {
          if (o.position) existing.position = { ...o.position }
          if (o.data) existing.data = o.data
        } else if (o.op === 'node+' || (o.position && o.data)) {
          flow.addNodes({ id: o.id, type: 'comfy', position: o.position ?? { x: 0, y: 0 }, data: o.data ?? {} })
        }
      } else if (o.op === 'node-') {
        flow.removeNodes(o.id)
      } else if (o.op === 'edge+') {
        // Inputs take one link: drop any other edge into the same handle first.
        const clash = flow.edges.value.filter((e) => e.id !== o.edge.id && e.target === o.edge.target && e.targetHandle === o.edge.targetHandle)
        if (clash.length) flow.removeEdges(clash.map((e) => e.id))
        if (flow.findEdge(o.edge.id)) flow.removeEdges(o.edge.id)
        flow.addEdges(flow.restyle(o.edge))
      } else if (o.op === 'edge-') {
        flow.removeEdges(o.id)
      }
    }
    await nextTick()
  } finally {
    // What we now show is what peers already know: don't echo it back.
    resetShadow()
    applyingRemote = false
  }
}

// ---------------------------------------------------------------- execution forwarding (host)

function execSnapshot() {
  return JSON.parse(
    JSON.stringify({
      running: state.running,
      queueRemaining: state.queueRemaining,
      executedNodes: [...state.executedNodes],
      nodeErrors: state.nodeErrors,
    }),
  )
}

async function forwardImages(items) {
  for (const item of items) {
    try {
      const res = await fetch(item.url)
      const blob = await res.blob()
      if (blob.size > MAX_IMAGE_BYTES) continue
      broadcast({
        t: 'image',
        nodeId: item.nodeId,
        promptId: item.promptId,
        filename: item.filename,
        mime: blob.type,
        buf: await blob.arrayBuffer(),
      })
    } catch {
      /* image fetch failed; guests just miss this one */
    }
  }
}

function watchHost() {
  let execTimer = null
  stopWatchers.push(
    watch(
      () => [state.running?.nodeId, state.running?.value, state.queueRemaining, state.executedNodes.size, state.nodeErrors],
      () => {
        clearTimeout(execTimer)
        execTimer = setTimeout(() => broadcast({ t: 'exec', ...execSnapshot() }), 60)
      },
    ),
    watch(
      () => state.gallery[0],
      (newest, prev) => {
        if (!newest || newest === prev) return
        const fresh = []
        for (const g of state.gallery) {
          if (g === prev) break
          fresh.push(g)
        }
        forwardImages(fresh.reverse())
      },
    ),
    watch(
      () => state.preview,
      async (url) => {
        if (!url || !guests.size) return
        try {
          const blob = await (await fetch(url)).blob()
          broadcast({ t: 'preview', mime: blob.type, buf: await blob.arrayBuffer() })
        } catch {
          /* ignore */
        }
      },
    ),
  )
}

// ---------------------------------------------------------------- peers + cursors

function publishPeers() {
  collab.peers = [collab.self, ...[...guests.values()].map((g) => g.info)]
  broadcast({ t: 'peers', peers: JSON.parse(JSON.stringify(collab.peers)) })
}

let cursorTimer = null
let pendingCursor = null
export function sendCursor(point) {
  if (!active()) return
  pendingCursor = point
  if (cursorTimer) return
  cursorTimer = setTimeout(() => {
    cursorTimer = null
    const { x, y } = pendingCursor
    if (collab.role === 'host') broadcast({ t: 'cursor', id: collab.self.id, x, y })
    else hostConn?.send({ t: 'cursor', x, y })
  }, 50)
}

function setCursor(id, x, y) {
  if (id === collab.self?.id) return
  collab.cursors = { ...collab.cursors, [id]: { x, y, t: Date.now() } }
}

function broadcast(msg, exceptId) {
  for (const [id, g] of guests) if (id !== exceptId && g.conn.open) g.conn.send(msg)
}

function active() {
  return collab.role === 'host' || collab.role === 'guest'
}

function startGraphWatch() {
  resetShadow()
  stopWatchers.push(
    watch(
      () => [flow.nodes.value.map((n) => [n.id, n.position, n.data]), flow.edges.value.map((e) => e.id + e.targetHandle)],
      scheduleDiff,
      { deep: true },
    ),
  )
}

function makePeer(id) {
  return new Promise((resolve, reject) => {
    const p = new Peer(id, { debug: 1 })
    p.once('open', () => resolve(p))
    p.once('error', (err) => {
      p.destroy()
      reject(err)
    })
  })
}

function describe(err) {
  switch (err?.type) {
    case 'peer-unavailable':
      return 'That session no longer exists (the host may have ended it).'
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the PeerJS server. Check your internet connection.'
    case 'browser-incompatible':
      return 'This browser does not support WebRTC data channels.'
    default:
      return err?.message || String(err)
  }
}

// ---------------------------------------------------------------- host

export async function startSession(name) {
  if (active()) return
  if (!state.defsLoaded || !rawObjectInfo) {
    toast('Connect to your ComfyUI server before starting a session.', 'warn')
    return
  }
  collab.name = name.trim() || 'Host'
  saveName(collab.name)
  collab.role = 'starting'
  collab.error = ''
  const sessionId = `cuw-${randomId()}`
  try {
    peer = await makePeer(sessionId)
  } catch (e) {
    collab.role = 'off'
    collab.error = describe(e)
    toast(`Could not start session: ${collab.error}`, 'error')
    return
  }
  collab.sessionId = sessionId
  collab.self = { id: sessionId, name: collab.name, color: COLORS[0], slot: 0, host: true }
  collab.peers = [collab.self]
  collab.role = 'host'
  idSpace.slot = 0
  idSpace.stride = STRIDE

  peer.on('connection', (conn) => onGuestConnection(conn))
  peer.on('disconnected', () => peer && !peer.destroyed && peer.reconnect())
  peer.on('error', (e) => e.type !== 'peer-unavailable' && toast(`Collaboration: ${describe(e)}`, 'error'))
  startGraphWatch()
  watchHost()
}

function freeSlot() {
  const used = new Set([0, ...[...guests.values()].map((g) => g.info.slot)])
  for (let s = 1; s < STRIDE; s++) if (!used.has(s)) return s
  return -1
}

function onGuestConnection(conn) {
  conn.on('data', (msg) => {
    if (!msg || typeof msg !== 'object') return
    const g = guests.get(conn.peer)
    if (msg.t === 'hello' && !g) {
      const slot = freeSlot()
      if (slot < 0) {
        conn.send({ t: 'bye', reason: 'Session is full.' })
        setTimeout(() => conn.close(), 200)
        return
      }
      const info = { id: conn.peer, name: String(msg.name || 'Guest').slice(0, 40), color: COLORS[slot % COLORS.length], slot }
      guests.set(conn.peer, { conn, info })
      // Flush pending local edits so the snapshot and the op stream agree.
      clearTimeout(diffTimer)
      const ops = diffGraph()
      if (ops.length) broadcast({ t: 'ops', ops, from: collab.self.id }, conn.peer)
      conn.send({
        t: 'welcome',
        self: info,
        objectInfo: JSON.stringify(rawObjectInfo),
        graph: JSON.parse(JSON.stringify(flow.serialize())),
        exec: execSnapshot(),
      })
      publishPeers()
      toast(`${info.name} joined`, 'info', 3000)
    } else if (g && msg.t === 'ops' && Array.isArray(msg.ops)) {
      hostSerial(() => applyOps(msg.ops))
      broadcast({ t: 'ops', ops: msg.ops, from: conn.peer }, conn.peer)
    } else if (g && msg.t === 'queue') {
      // A guest pressed Queue: run it here, on the host's ComfyUI.
      hostSerial(async () => {
        await new Promise((r) => setTimeout(r, 60)) // let watchers settle on the applied edits
        const count = Math.min(100, Math.max(1, msg.count | 0))
        toast(`${g.info.name} queued ${count > 1 ? `${count} runs` : 'a run'}`, 'info', 3000)
        const res = Array.isArray(msg.prompts) && msg.prompts.length
          ? await flow.queuePrompts(msg.prompts.slice(0, 100))
          : await flow.queueOnHost(count)
        if (conn.open) conn.send({ t: 'queued', reqId: msg.reqId, ...res })
      })
    } else if (g && msg.t === 'cursor') {
      setCursor(conn.peer, msg.x, msg.y)
      broadcast({ t: 'cursor', id: conn.peer, x: msg.x, y: msg.y }, conn.peer)
    }
  })
  const drop = () => {
    const g = guests.get(conn.peer)
    if (!g) return
    guests.delete(conn.peer)
    const { [conn.peer]: _, ...rest } = collab.cursors
    collab.cursors = rest
    publishPeers()
    toast(`${g.info.name} left`, 'info', 3000)
  }
  conn.on('close', drop)
  conn.on('error', drop)
}

export function kick(peerId) {
  const g = guests.get(peerId)
  if (!g) return
  g.conn.send({ t: 'bye', reason: 'The host removed you from the session.' })
  setTimeout(() => g.conn.close(), 200)
}

// ---------------------------------------------------------------- guest

export async function joinSession(code, name) {
  const sessionId = parseJoinCode(code)
  if (!sessionId) {
    collab.error = 'That is not a valid invite link or code.'
    return false
  }
  if (active()) leaveSession({ silent: true })
  collab.name = name.trim() || 'Guest'
  saveName(collab.name)
  collab.role = 'joining'
  collab.error = ''
  try {
    peer = await makePeer(`cuw-g-${randomId(8)}`)
  } catch (e) {
    collab.role = 'off'
    collab.error = describe(e)
    return false
  }
  return new Promise((resolve) => {
    const conn = peer.connect(sessionId, { reliable: true })
    hostConn = conn
    const fail = (reason) => {
      if (collab.role === 'joining') {
        collab.error = reason
        cleanup()
        resolve(false)
      }
    }
    const timeout = setTimeout(() => fail('Timed out reaching the host. They may be offline or behind a strict firewall.'), 20000)
    peer.on('error', (e) => fail(describe(e)))
    conn.on('open', () => conn.send({ t: 'hello', name: collab.name }))
    conn.on('data', async (msg) => {
      if (!msg || typeof msg !== 'object') return
      if (msg.t === 'welcome') {
        clearTimeout(timeout)
        await onWelcome(msg, sessionId)
        resolve(true)
      } else if (msg.t === 'ops') {
        applyOps(msg.ops)
      } else if (msg.t === 'peers') {
        collab.peers = msg.peers
      } else if (msg.t === 'cursor') {
        setCursor(msg.id, msg.x, msg.y)
      } else if (msg.t === 'exec') {
        applyExec(msg)
      } else if (msg.t === 'image') {
        addImage(msg)
      } else if (msg.t === 'preview') {
        if (state.preview) URL.revokeObjectURL(state.preview)
        state.preview = URL.createObjectURL(new Blob([msg.buf], { type: msg.mime }))
      } else if (msg.t === 'queued') {
        pendingQueues.get(msg.reqId)?.(msg)
        pendingQueues.delete(msg.reqId)
      } else if (msg.t === 'bye') {
        toast(msg.reason || 'Session ended', 'warn')
        leaveSession({ silent: true })
      }
    })
    conn.on('close', () => {
      if (collab.role === 'guest') {
        toast('The host ended the session.', 'warn')
        leaveSession({ silent: true })
      } else fail('The host closed the connection.')
    })
    conn.on('error', (e) => fail(describe(e)))
  })
}

const pendingQueues = new Map()

// Guest: ask the host to queue the shared graph on its machine. Resolves with the host's result.
export function requestQueue(count = 1, prompts) {
  if (collab.role !== 'guest' || !hostConn?.open) return Promise.resolve({ ok: false, error: 'Not connected to the host.' })
  // Flush our pending edits first so the host runs exactly what we see.
  clearTimeout(diffTimer)
  const ops = diffGraph()
  if (ops.length) hostConn.send({ t: 'ops', ops })
  const reqId = randomId(6)
  hostConn.send({ t: 'queue', count, reqId, prompts })
  return new Promise((resolve) => {
    pendingQueues.set(reqId, resolve)
    setTimeout(() => {
      if (pendingQueues.delete(reqId)) resolve({ ok: false, error: 'The host did not respond.' })
    }, 30000)
  })
}

async function onWelcome(msg, sessionId) {
  disconnectServer('session')
  setObjectInfo(JSON.parse(msg.objectInfo))
  collab.sessionId = sessionId
  collab.self = msg.self
  idSpace.slot = msg.self.slot
  idSpace.stride = STRIDE
  collab.role = 'guest'
  state.gallery.splice(0)
  state.nodeOutputs = {}
  applyingRemote = true
  try {
    await flow.applyGraph(msg.graph)
    await nextTick()
  } finally {
    applyingRemote = false
  }
  applyExec(msg.exec)
  startGraphWatch()
  toast('Joined the session', 'success', 3000)
}

function applyExec(e) {
  state.running = e.running
  state.queueRemaining = e.queueRemaining
  state.executedNodes = new Set(e.executedNodes)
  state.nodeErrors = e.nodeErrors ?? {}
  if (!e.running && state.preview) {
    URL.revokeObjectURL(state.preview)
    state.preview = null
  }
}

function addImage(m) {
  const url = URL.createObjectURL(new Blob([m.buf], { type: m.mime }))
  const item = { url, filename: m.filename, promptId: m.promptId, nodeId: m.nodeId, time: Date.now() }
  state.gallery.unshift(item)
  const list = state.nodeOutputs[m.nodeId]?.filter((o) => o.promptId === m.promptId) ?? []
  state.nodeOutputs[m.nodeId] = [...list, item]
}

// ---------------------------------------------------------------- teardown

function cleanup() {
  for (const stop of stopWatchers) stop()
  stopWatchers = []
  clearTimeout(diffTimer)
  for (const g of guests.values()) g.conn.close()
  guests.clear()
  hostConn?.close()
  hostConn = null
  peer?.destroy()
  peer = null
  collab.role = 'off'
  collab.sessionId = ''
  collab.self = null
  collab.peers = []
  collab.cursors = {}
  idSpace.slot = 0
  idSpace.stride = 1
}

export function leaveSession({ silent = false } = {}) {
  const wasGuest = collab.role === 'guest' || collab.role === 'joining'
  if (collab.role === 'host') broadcast({ t: 'bye', reason: 'The host ended the session.' })
  // Give the goodbye a moment to flush before closing channels.
  setTimeout(cleanup, collab.role === 'host' ? 150 : 0)
  if (wasGuest) {
    state.running = null
    // Guests borrowed the host's node list; reconnect to our own server.
    connect(state.serverUrl)
  }
  if (!silent) toast('Left the session', 'info', 2500)
}

window.addEventListener('beforeunload', () => {
  if (collab.role === 'host') broadcast({ t: 'bye', reason: 'The host ended the session.' })
})


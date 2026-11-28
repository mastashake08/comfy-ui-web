// Conversions between the Vue Flow graph and ComfyUI formats.
//
// Graph node:  { id, type: 'comfy', position, data: { classType, widgets: {name: value}, control: {name: mode}, title? } }
// Graph edge:  { id, source, target, sourceHandle: 'out-<index>', targetHandle: '<input name>', data: { type } }
// API prompt:  { [id]: { class_type, inputs: { name: value | [sourceId, outputIndex] } } }

import { SEED_CONTROLS, typeColor, expandInputs } from './nodeDefs.js'

export const FORMAT = 'comfy-ui-web'

export function outHandle(index) {
  return `out-${index}`
}

export function outIndex(handle) {
  return Number(String(handle).replace('out-', ''))
}

export function makeEdge(source, sourceIndex, target, inputName, type) {
  return {
    id: `e${source}:${sourceIndex}-${target}:${inputName}`,
    source: String(source),
    target: String(target),
    sourceHandle: outHandle(sourceIndex),
    targetHandle: inputName,
    data: { type },
    style: { stroke: typeColor(type), color: typeColor(type), strokeWidth: 2.25 },
  }
}

export function makeNode(def, id, position, { widgets = {}, control = {}, title, rows } = {}) {
  const data = {
    classType: def?.classType ?? 'Unknown',
    // Keep every given value, including ones for inputs the def doesn't (yet) list.
    widgets: { ...widgets },
    control: { ...control },
    rows: { ...inferRows(def, widgets), ...rows },
    ...(title ? { title } : {}),
  }
  if (def) fillDefaults(def, data)
  return {
    id: String(id),
    type: 'comfy',
    position: { x: position?.x ?? 0, y: position?.y ?? 0 },
    data,
  }
}

// The node's current concrete inputs (see expandInputs). `connected` = handle names with links.
export function nodeInputs(def, data, connected) {
  return expandInputs(def, data.widgets, connected, data.rows)
}

// Give every visible widget a value and every seed a control mode. Returns true if changed.
export function fillDefaults(def, data, connected) {
  let changed = false
  data.widgets ??= {}
  data.control ??= {}
  data.rows ??= {}
  // Selecting a dynamic option can reveal more widgets, so repeat until stable.
  for (let pass = 0; pass < 8; pass++) {
    let added = false
    for (const input of nodeInputs(def, data, connected)) {
      if (!input.widget) continue
      if (!(input.name in data.widgets)) {
        data.widgets[input.name] = structuredCloneSafe(input.default)
        added = changed = true
      }
      if (input.seedControl && !data.control[input.name]) {
        data.control[input.name] = 'randomize'
        changed = true
      }
    }
    if (!added) break
  }
  return changed
}

// Row counts for dynamic groups, inferred from "<group>.<row>.<field>" widget keys.
function inferRows(def, widgets) {
  const rows = {}
  for (const input of def?.inputs ?? []) {
    if (input.kind !== 'dyngroup') continue
    for (const key of Object.keys(widgets)) {
      const m = key.startsWith(`${input.name}.`) && key.slice(input.name.length + 1).match(/^(\d+)\./)
      if (m) rows[input.name] = Math.max(rows[input.name] ?? 0, Number(m[1]) + 1)
    }
  }
  return rows
}

function structuredCloneSafe(v) {
  return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v
}

// In a collaboration session each participant allocates ids from its own residue class
// (id % stride === slot) so nodes added at the same moment never collide.
export const idSpace = { slot: 0, stride: 1 }

export function nextId(nodes) {
  let max = 0
  for (const n of nodes) {
    const v = Number(n.id)
    if (Number.isFinite(v) && v > max) max = v
  }
  const { slot, stride } = idSpace
  let id = max + 1
  while (id % stride !== slot % stride) id++
  return id
}

// ---------------------------------------------------------------------------
// Graph -> API prompt

export class PromptBuildError extends Error {}

export function toPrompt(nodes, edges, defs) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const incoming = new Map() // targetId -> Map(inputName -> edge)
  for (const e of edges) {
    if (!incoming.has(e.target)) incoming.set(e.target, new Map())
    incoming.get(e.target).set(e.targetHandle, e)
  }

  const outputs = nodes.filter((n) => !n.data.muted && defs[n.data.classType]?.outputNode)
  if (!outputs.length) {
    throw new PromptBuildError('The graph has no output node (e.g. Save Image or Preview Image).')
  }

  // Only send output nodes and everything upstream of them.
  const include = new Set()
  const stack = outputs.map((n) => n.id)
  while (stack.length) {
    const id = stack.pop()
    if (include.has(id)) continue
    include.add(id)
    for (const e of incoming.get(id)?.values() ?? []) stack.push(e.source)
  }

  const prompt = {}
  const problems = []
  for (const id of include) {
    const node = byId.get(id)
    if (!node) continue
    const def = defs[node.data.classType]
    if (!def) {
      problems.push(`Node #${id} uses unknown type "${node.data.classType}" (missing custom node?).`)
      continue
    }
    if (node.data.muted) {
      problems.push(`Node #${id} (${def.displayName}) is muted but something downstream needs it.`)
      continue
    }
    const inputs = {}
    const links = incoming.get(id) ?? new Map()
    for (const input of nodeInputs(def, node.data, new Set(links.keys()))) {
      if (input.kind === 'dyngroup') continue // header only; its rows are separate entries
      const link = links.get(input.name)
      if (link) {
        inputs[input.name] = [link.source, outIndex(link.sourceHandle)]
      } else if (input.widget) {
        inputs[input.name] = node.data.widgets?.[input.name] ?? input.default
      } else if (!input.optional) {
        problems.push(`${def.displayName} #${id}: required input "${input.name}" is not connected.`)
      }
    }
    prompt[id] = { class_type: def.classType, inputs, _meta: { title: node.data.title || def.displayName } }
  }
  if (problems.length) throw new PromptBuildError(problems.join('\n'))
  return prompt
}

// After queueing, apply seed "control after generate" behaviour.
export function nextSeed(value, mode, input) {
  const min = input?.options?.min ?? 0
  const max = Math.min(input?.options?.max ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
  switch (mode) {
    case 'increment':
      return value + 1 > max ? min : value + 1
    case 'decrement':
      return value - 1 < min ? max : value - 1
    case 'randomize': {
      const range = Math.min(max - min, 2 ** 50)
      return min + Math.floor(Math.random() * (range + 1))
    }
    default:
      return value
  }
}

// ---------------------------------------------------------------------------
// Layout

// Columns by longest path from sources; rows stacked by measured or estimated height.
// Layered layout: columns by longest path from sources; within a column nodes are ordered by
// the average row of the nodes feeding them (fewer crossings); columns are centred vertically.
export function layout(nodes, edges, { heightOf = () => 220, widthOf = () => 340, gapX = 140, gapY = 56 } = {}) {
  const depth = new Map(nodes.map((n) => [n.id, 0]))
  const ids = new Set(nodes.map((n) => n.id))
  const valid = edges.filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)
  for (let i = 0; i < nodes.length; i++) {
    let changed = false
    for (const e of valid) {
      const d = depth.get(e.source) + 1
      if (d > depth.get(e.target)) {
        depth.set(e.target, d)
        changed = true
      }
    }
    if (!changed) break
  }
  // Pull pure sources (loaders etc.) right next to their first consumer instead of column 0.
  for (const n of nodes) {
    const outs = valid.filter((e) => e.source === n.id)
    const ins = valid.some((e) => e.target === n.id)
    if (!ins && outs.length) depth.set(n.id, Math.max(0, Math.min(...outs.map((e) => depth.get(e.target))) - 1))
  }

  const columns = []
  for (const n of nodes) (columns[depth.get(n.id)] ??= []).push(n)
  const order = new Map()
  const positions = {}
  let x = 0
  const heights = []
  for (const col of columns) {
    if (!col) continue
    const bary = (n) => {
      const src = valid.filter((e) => e.target === n.id && order.has(e.source)).map((e) => order.get(e.source))
      return src.length ? src.reduce((a, b) => a + b, 0) / src.length : Infinity
    }
    col.sort((a, b) => bary(a) - bary(b) || Number(a.id) - Number(b.id))
    let y = 0
    for (const n of col) {
      positions[n.id] = { x, y }
      order.set(n.id, y + heightOf(n) / 2) // centre row, used by the next columns' ordering
      y += heightOf(n) + gapY
    }
    heights.push([col, y - gapY])
    x += Math.max(...col.map(widthOf)) + gapX
  }
  // Centre each column on the tallest one.
  const tallest = Math.max(0, ...heights.map(([, h]) => h))
  for (const [col, h] of heights) for (const n of col) positions[n.id].y += (tallest - h) / 2
  return positions
}

export function estimateHeight(def) {
  if (!def) return 120
  let h = 40 + def.outputs.length * 22
  for (const i of def.inputs) {
    if (i.widget && i.type === 'STRING' && i.options.multiline) h += 100
    else h += 28
  }
  return h
}

// ---------------------------------------------------------------------------
// API prompt -> graph

export function fromApiPrompt(prompt, defs) {
  const nodes = []
  const edges = []
  for (const [id, entry] of Object.entries(prompt)) {
    const def = defs[entry.class_type] ?? { classType: entry.class_type, inputs: [], outputs: [] }
    const widgets = {}
    for (const [name, value] of Object.entries(entry.inputs ?? {})) {
      if (isLink(value)) {
        const srcDef = defs[prompt[value[0]]?.class_type]
        const type = srcDef?.outputs?.[value[1]]?.type ?? '*'
        edges.push(makeEdge(value[0], value[1], id, name, type))
      } else {
        widgets[name] = value
      }
    }
    nodes.push(makeNode(def, id, { x: 0, y: 0 }, { widgets, title: entry._meta?.title }))
  }
  const pos = layout(nodes, edges, { heightOf: (n) => estimateHeight(defs[n.data.classType]) })
  for (const n of nodes) n.position = pos[n.id]
  return { nodes, edges }
}

function isLink(v) {
  return Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && Number.isInteger(v[1])
}

export function isApiPrompt(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
  const vals = Object.values(obj)
  return vals.length > 0 && vals.every((v) => v && typeof v === 'object' && typeof v.class_type === 'string')
}

// ---------------------------------------------------------------------------
// ComfyUI (LiteGraph) UI workflow -> graph

const FRONTEND_ONLY = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode'])

export function isUiWorkflow(obj) {
  return obj && Array.isArray(obj.nodes) && Array.isArray(obj.links)
}

export function fromUiWorkflow(wf, defs) {
  const warnings = []
  const wfNodes = new Map(wf.nodes.map((n) => [n.id, n]))
  // links: [id, originId, originSlot, targetId, targetSlot, type] (or object form in newer versions)
  const links = new Map()
  for (const l of wf.links) {
    const link = Array.isArray(l)
      ? { id: l[0], origin_id: l[1], origin_slot: l[2], target_id: l[3], target_slot: l[4], type: l[5] }
      : l
    links.set(link.id, link)
  }

  // Follow Reroute chains back to the real source.
  const resolveSource = (link, seen = new Set()) => {
    const origin = wfNodes.get(link.origin_id)
    if (origin?.type === 'Reroute' && !seen.has(origin.id)) {
      seen.add(origin.id)
      const upstream = links.get(origin.inputs?.[0]?.link)
      return upstream ? resolveSource(upstream, seen) : null
    }
    return { nodeId: link.origin_id, slot: link.origin_slot, node: origin }
  }

  const nodes = []
  const edges = []
  const primitiveValues = [] // [targetId, inputName, value]

  for (const n of wf.nodes) {
    if (n.type === 'PrimitiveNode') {
      const value = Array.isArray(n.widgets_values) ? n.widgets_values[0] : undefined
      for (const linkId of n.outputs?.[0]?.links ?? []) {
        const link = links.get(linkId)
        const target = link && wfNodes.get(link.target_id)
        const inputName = target?.inputs?.[link.target_slot]?.name
        if (inputName !== undefined) primitiveValues.push([String(link.target_id), inputName, value])
      }
      continue
    }
    if (FRONTEND_ONLY.has(n.type)) continue
    if (n.mode === 4) warnings.push(`Node #${n.id} (${n.type}) was bypassed; imported as muted.`)

    const def = defs[n.type]
    if (!def) warnings.push(`Unknown node type "${n.type}" (#${n.id}) — install the custom node on the server.`)

    const { widgets, control } = assignWidgetValues(def, n.widgets_values)
    const node = makeNode(def ?? { classType: n.type, inputs: [], outputs: [] }, n.id, { x: n.pos?.[0] ?? n.pos?.['0'] ?? 0, y: n.pos?.[1] ?? n.pos?.['1'] ?? 0 }, { widgets, control, title: n.title })
    if (n.mode === 2 || n.mode === 4) node.data.muted = true
    // Official templates list where to download each model the node uses.
    if (Array.isArray(n.properties?.models) && n.properties.models.length) node.data.models = n.properties.models
    // Without a definition we can't map positional widget values to names yet; keep them for later.
    if (!def && n.widgets_values != null) node.data.pendingWidgets = n.widgets_values
    nodes.push(node)

    for (const input of n.inputs ?? []) {
      if (input.link == null) continue
      const link = links.get(input.link)
      if (!link) continue
      const src = resolveSource(link)
      if (!src || !src.node || FRONTEND_ONLY.has(src.node.type)) continue
      const srcDef = defs[src.node.type]
      const type = srcDef?.outputs?.[src.slot]?.type ?? link.type ?? '*'
      edges.push(makeEdge(src.nodeId, src.slot, n.id, input.name, type))
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (const [id, name, value] of primitiveValues) {
    const node = byId.get(id)
    if (node && value !== undefined) node.data.widgets[name] = value
  }
  // Primitive-driven widgets are now plain values; drop edges into them that came from primitives.
  return { nodes, edges, warnings }
}

// Once a node's definition is available: apply stashed workflow values and fill in defaults.
// Returns true if the node data changed.
export function hydrateNode(node, defs) {
  const def = defs[node.data.classType]
  if (!def) return false
  let changed = false
  if (node.data.pendingWidgets != null) {
    const { widgets, control } = assignWidgetValues(def, node.data.pendingWidgets)
    node.data.widgets = { ...node.data.widgets, ...widgets }
    node.data.control = { ...node.data.control, ...control }
    delete node.data.pendingWidgets
    changed = true
  }
  node.data.rows = { ...inferRows(def, node.data.widgets ?? {}), ...node.data.rows }
  return fillDefaults(def, node.data) || changed
}

// Map a LiteGraph widgets_values array onto widget names. Widgets are visited in display order,
// re-expanding after each value so a dynamic dropdown's chosen option decides what comes next.
function assignWidgetValues(def, values) {
  const widgets = {}
  const control = {}
  if (!def || values == null) return { widgets, control }
  if (!Array.isArray(values)) {
    for (const i of expandInputs(def, values)) if (i.widget && i.name in values) widgets[i.name] = values[i.name]
    return { widgets, control }
  }
  const done = new Set()
  let p = 0
  while (p < values.length) {
    const input = expandInputs(def, widgets).find((i) => i.widget && !done.has(i.name))
    if (!input) break
    done.add(input.name)
    widgets[input.name] = values[p++]
    if (input.seedControl && SEED_CONTROLS.includes(values[p])) control[input.name] = values[p++]
    // LoadImage-style upload widgets store an extra value after the combo.
    if (input.options?.image_upload && values[p] === 'image') p++
  }
  return { widgets, control }
}

// ---------------------------------------------------------------------------
// PNG metadata (ComfyUI embeds "workflow" and "prompt" in tEXt chunks)

export async function readPngMetadata(file) {
  const buf = new Uint8Array(await file.arrayBuffer())
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]
  if (!sig.every((b, i) => buf[i] === b)) return null
  const view = new DataView(buf.buffer)
  const out = {}
  const latin1 = new TextDecoder('latin1')
  const utf8 = new TextDecoder()
  let pos = 8
  while (pos + 8 <= buf.length) {
    const len = view.getUint32(pos)
    const type = latin1.decode(buf.subarray(pos + 4, pos + 8))
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'tEXt') {
      const nul = data.indexOf(0)
      out[latin1.decode(data.subarray(0, nul))] = utf8.decode(data.subarray(nul + 1))
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0)
      const key = latin1.decode(data.subarray(0, nul))
      const compressed = data[nul + 1]
      let p = nul + 3
      p = data.indexOf(0, p) + 1 // language tag
      p = data.indexOf(0, p) + 1 // translated keyword
      if (!compressed) out[key] = utf8.decode(data.subarray(p))
    } else if (type === 'IEND') break
    pos += 12 + len
  }
  return out
}

// ---------------------------------------------------------------------------
// Default text-to-image workflow

export function defaultPrompt(defs) {
  const ckpt = defs.CheckpointLoaderSimple?.inputs.find((i) => i.name === 'ckpt_name')?.values?.[0] ?? ''
  return {
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: 'a cozy cabin in a snowy forest at dusk, warm light in the windows, highly detailed', clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, watermark, text', clip: ['4', 1] } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    3: {
      class_type: 'KSampler',
      inputs: {
        seed: Math.floor(Math.random() * 2 ** 32),
        steps: 20,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'ComfyUIWeb', images: ['8', 0] } },
  }
}

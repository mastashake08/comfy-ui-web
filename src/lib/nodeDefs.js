// Normalizes ComfyUI /object_info into a shape that is convenient for the editor.

export const WIDGET_TYPES = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'])
export const SEED_CONTROLS = ['fixed', 'increment', 'decrement', 'randomize']

const DYNCOMBO = 'COMFY_DYNAMICCOMBO_V3'
const AUTOGROW = 'COMFY_AUTOGROW_V3'
const DYNGROUP = 'COMFY_DYNAMICGROUP_V3'
const MATCHTYPE = 'COMFY_MATCHTYPE_V3'

function parseSection(section, optionalSection, order) {
  const names = order ?? Object.keys(section ?? {})
  return names.filter((n) => section && n in section).map((n) => parseInput(n, section[n], optionalSection))
}

function parseInputs(inputs, order) {
  return [
    ...parseSection(inputs?.required, false, order?.required),
    ...parseSection(inputs?.optional, true, order?.optional),
  ]
}

// Input kinds:
//   plain    – a socket, or a widget when `widget` is true
//   dyncombo – dropdown whose selected option adds nested inputs (sent as "<name>.<child>")
//   autogrow – repeated sockets "<name>.<slot>" that appear as you connect them
//   dyngroup – repeated widget rows "<name>.<row>.<field>"
function parseInput(name, spec, optional) {
  const [rawType, opts = {}] = Array.isArray(spec) ? spec : [spec]

  if (rawType === DYNCOMBO) {
    const choices = (opts.options ?? []).map((o) => ({ key: String(o.key), inputs: parseInputs(o.inputs) }))
    const values = choices.map((c) => c.key)
    return {
      name, kind: 'dyncombo', type: 'COMBO', optional, widget: true, options: opts, values,
      choices: Object.fromEntries(choices.map((c) => [c.key, c.inputs])),
      default: opts.default !== undefined && values.includes(opts.default) ? opts.default : values[0] ?? '',
    }
  }

  if (rawType === AUTOGROW) {
    const t = opts.template ?? {}
    const [tmpl] = parseInputs(t.input)
    const slotNames = t.names ?? Array.from({ length: t.max ?? 10 }, (_, i) => `${t.prefix ?? 'input'}${i}`)
    const required = !!t.input?.required && Object.keys(t.input.required).length > 0
    return {
      name, kind: 'autogrow', type: tmpl?.type ?? '*', optional, widget: false, options: opts,
      slotNames, min: t.min ?? 1, templateRequired: required && !optional,
    }
  }

  if (rawType === DYNGROUP) {
    return {
      name, kind: 'dyngroup', type: DYNGROUP, optional, widget: false, options: opts,
      fields: parseInputs(opts.template), min: opts.min ?? 0, max: opts.max ?? 20, groupName: opts.group_name || 'Row',
    }
  }

  let type = rawType
  let values = null
  if (rawType === MATCHTYPE) {
    type = opts.template?.allowed_types || '*'
  } else if (Array.isArray(rawType)) {
    type = 'COMBO'
    values = rawType
  } else if (rawType === 'COMBO') {
    values = opts.options ?? []
  }
  const widget = WIDGET_TYPES.has(type) && !opts.forceInput
  const input = { name, kind: 'plain', type, optional, widget, options: opts, values }
  if (widget) {
    input.default = defaultValue(input)
    input.seedControl =
      type === 'INT' && (opts.control_after_generate || name === 'seed' || name === 'noise_seed')
  }
  return input
}

// The concrete inputs a node has right now, given its widget values, connected handles and
// dynamic-group row counts. Names are full prompt keys ("format.codec.crf"); `depth` and
// `label` are for display. Every consumer (rendering, validation, prompt) uses this list.
export function expandInputs(def, widgets = {}, connected = new Set(), rows = {}) {
  const out = []
  const walk = (inputs, prefix, depth, parentOptional) => {
    for (const input of inputs) {
      if (input.options?.hidden === true) continue // legacy inputs the official UI hides too
      const name = prefix ? `${prefix}.${input.name}` : input.name
      const optional = input.optional || parentOptional
      if (input.kind === 'dyncombo') {
        out.push({ ...input, name, label: input.options.display_name || input.name, depth, optional })
        const key = widgets[name] ?? input.default
        walk(input.choices[key] ?? [], name, depth + 1, optional)
      } else if (input.kind === 'autogrow') {
        let last = -1
        input.slotNames.forEach((slot, i) => connected.has(`${name}.${slot}`) && (last = i))
        const shown = Math.min(input.slotNames.length, Math.max(input.min, last + 2))
        for (let i = 0; i < shown; i++) {
          const slot = input.slotNames[i]
          out.push({
            name: `${name}.${slot}`, label: slot, kind: 'plain', type: input.type, widget: false, depth,
            optional: optional || !input.templateRequired || i >= input.min, options: {}, growOf: name,
          })
        }
      } else if (input.kind === 'dyngroup') {
        const count = Math.min(input.max, Math.max(input.min, rows[name] ?? input.min))
        out.push({ ...input, name, label: input.options.display_name || input.name, depth, optional, rowCount: count })
        for (let r = 0; r < count; r++) {
          for (const f of input.fields) {
            out.push({ ...f, name: `${name}.${r}.${f.name}`, label: f.name, depth: depth + 1, optional: optional || f.optional, row: r, groupOf: name })
          }
        }
      } else {
        out.push({ ...input, name, label: input.options.display_name || input.name, depth, optional })
      }
    }
  }
  walk(def?.inputs ?? [], '', 0, false)
  return out
}

function defaultValue({ type, options, values }) {
  if (options.default !== undefined) return options.default
  switch (type) {
    case 'COMBO':
      return values?.[0] ?? ''
    case 'INT':
    case 'FLOAT':
      return options.min ?? 0
    case 'BOOLEAN':
      return false
    default:
      return ''
  }
}

export function normalizeDefs(objectInfo) {
  const defs = {}
  for (const [classType, info] of Object.entries(objectInfo || {})) {
    const required = info.input?.required ?? {}
    const optional = info.input?.optional ?? {}
    const order = info.input_order
    const inputs = parseInputs({ required, optional }, order)
    const outputs = (info.output ?? []).map((t, i) => ({
      type: Array.isArray(t) ? 'COMBO' : t === MATCHTYPE ? '*' : t,
      name: info.output_name?.[i] ?? (Array.isArray(t) ? 'COMBO' : t),
      isList: !!info.output_is_list?.[i],
    }))
    defs[classType] = {
      classType,
      displayName: info.display_name || info.name || classType,
      category: info.category || 'uncategorized',
      description: info.description || '',
      outputNode: !!info.output_node,
      deprecated: !!info.deprecated,
      experimental: !!info.experimental,
      inputs,
      outputs,
    }
  }
  return defs
}

// Do two socket types connect? Supports '*' wildcards and comma-separated unions.
export function typesCompatible(outType, inType) {
  if (!outType || !inType) return false
  if (outType === '*' || inType === '*') return true
  const a = String(outType).split(',')
  const b = String(inType).split(',')
  return a.some((t) => b.includes(t))
}

const KNOWN_COLORS = {
  MODEL: '#b39ddb',
  CLIP: '#ffd54f',
  VAE: '#ef5350',
  CONDITIONING: '#ffa726',
  LATENT: '#f48fb1',
  IMAGE: '#64b5f6',
  MASK: '#81c784',
  CONTROL_NET: '#4db6ac',
  CLIP_VISION: '#a1887f',
  CLIP_VISION_OUTPUT: '#bcaaa4',
  STYLE_MODEL: '#90a4ae',
  UPSCALE_MODEL: '#9575cd',
  INT: '#9ccc65',
  FLOAT: '#aed581',
  STRING: '#80cbc4',
  BOOLEAN: '#e6ee9c',
  COMBO: '#b0bec5',
}

export function typeColor(type) {
  if (KNOWN_COLORS[type]) return KNOWN_COLORS[type]
  let h = 0
  for (const c of String(type)) h = (h * 31 + c.charCodeAt(0)) % 360
  return `hsl(${h} 55% 65%)`
}

// Per-category accent (hue) and icon key; nodes are tinted by what they do.
const CATEGORY_STYLES = [
  [/loader|model_patches|checkpoint/i, 268, 'loader'],
  [/conditioning|clip|text|prompt/i, 38, 'conditioning'],
  [/sampl|guider|sigmas|noise|scheduler/i, 158, 'sampling'],
  [/latent/i, 330, 'latent'],
  [/video|animat|frame/i, 12, 'video'],
  [/audio/i, 185, 'audio'],
  [/mask|segment/i, 128, 'mask'],
  [/image|upscal|preview|save/i, 208, 'image'],
  [/api node|api_node|partner/i, 290, 'api'],
  [/util|logic|primitive|math/i, 220, 'utility'],
]

export function categoryStyle(category = '') {
  for (const [re, hue, icon] of CATEGORY_STYLES) if (re.test(category)) return { hue, icon }
  let h = 0
  for (const c of category) h = (h * 31 + c.charCodeAt(0)) % 360
  return { hue: h, icon: 'other' }
}

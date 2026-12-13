// /v1/models also lists text, video, embeddings and image token counters.
// Only route families whose request AND result protocols we implement.
function family(id, defaults) {
  if (/^gpt-image-\d+(?:\.\d+)*(?:-(?:mini|flare|sunburst|preview))?$/.test(id)) {
    const base = defaults["gpt-image-2"]
    return { mode: base.mode, capabilities: { ...base.capabilities, mask: false,
      sizes: ["1024x1024", "1536x1024", "1024x1536"], qualities: ["low", "medium", "high"], outputFormats: ["png", "jpeg", "webp"] } }
  }
  if (/^gemini-nano-banana-\d+(?:\.\d+)*(?:-preview)?$/.test(id)) {
    return { mode: "gemini", capabilities: { ...defaults["gemini-nano-banana-3"].capabilities, resolutions: ["1K", "2K", "4K"] } }
  }
  if (/^gemini-\d+(?:\.\d+)*-(?:pro|flash(?:-lite)?)-image(?:-preview)?$/.test(id)) {
    const legacy = id.startsWith("gemini-2.5-flash-image")
    return { mode: "gemini", capabilities: { generate: true, edit: true, mask: false, maxReferences: legacy ? 3 : 14,
      aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"],
      resolutions: legacy || id.includes("-lite-") ? [] : ["1K", "2K", "4K"] } }
  }
}

function declaredCapabilities(row, definition) {
  const caps = { ...definition.capabilities }
  const params = row.supported_parameters
  const keys = definition.mode === "gemini"
    ? [["aspectRatios", "aspect_ratio", /^[1-9]\d*(?:\.\d+)?:[1-9]\d*(?:\.\d+)?$/], ["resolutions", "resolution", /^\d+(?:\.\d+)?K$/]]
    : [["sizes", "size", /^[1-9]\d*x[1-9]\d*$/], ["qualities", "quality", /^[a-z0-9_-]+$/i],
      ["backgrounds", "background", /^(auto|opaque|transparent)$/], ["outputFormats", "output_format", caps.gif ? /^(png|jpeg|webp|gif)$/ : /^(png|jpeg|webp)$/]]
  for (const [field, key, pattern] of keys) {
    const values = params?.[key]?.values ?? row.capabilities?.[field]
    if (values === undefined) continue
    if (!Array.isArray(values) || !values.length || !values.every(v => typeof v === "string" && pattern.test(v))) return
    caps[field] = [...new Set(values)]
  }
  const limits = [params?.input_references?.max, row.capabilities?.maxReferences, row.capabilities?.image_total_limit].filter(n => n != null)
  if (limits.some(n => !Number.isSafeInteger(n) || n < 0)) return
  if (limits.length) caps.maxReferences = Math.min(...limits)
  if (caps.maxReferences === 0 || row.capabilities?.edit === false || row.capabilities?.input?.image === false) {
    Object.assign(caps, { edit: false, mask: false, markup: false, maxReferences: 0 })
  }
  const min = params?.input_references?.min ?? 0
  if (![0, 1].includes(min)) return
  if (min === 1 || row.capabilities?.generate === false) caps.generate = false
  if (!caps.generate && (!caps.edit || !caps.maxReferences)) return
  return caps
}

export async function discoverImages({ api, key, signal, defaults, overrides = {} }) {
  const url = api.replace(/\/(?:v1|v1beta)\/?$/, "").replace(/\/+$/, "") + "/v1/models"
  const response = await fetch(url, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, redirect: "error", signal })
  if (!response.ok) throw new Error(`Model discovery returned HTTP ${response.status}`)
  const result = await response.json()
  if (result?.success === false || result?.error || result?.has_more || result?.next_page_token || !Array.isArray(result?.data) ||
      !result.data.length || result.data.some(row => typeof row?.id !== "string" || !row.id.trim())) {
    throw new Error("Incomplete image model catalog")
  }
  const found = new Map()
  const pending = []
  for (const row of result.data) {
    const { id, supported_endpoint_types: endpoints } = row
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,179}$/.test(id) || id.endsWith("-count")) continue
    const known = Object.hasOwn(defaults, id) && defaults[id]
    const definition = known || family(id, defaults)
    const image = Array.isArray(endpoints) && endpoints.includes("image-generation")
    if (!definition) {
      if (image || /(?:image|banana|seedream|flux|recraft|ideogram)/i.test(id)) pending.push(id)
      continue
    }
    if (endpoints != null && (!Array.isArray(endpoints) || !(image || endpoints.includes(definition.mode === "gemini" ? "gemini" : "openai")))) {
      pending.push(id)
      continue
    }
    const caps = declaredCapabilities(row, definition)
    if (!caps) { pending.push(id); continue }
    found.set(id, { id, mode: definition.mode, name: definition.name ?? id,
      capabilities: { ...caps, ...overrides[id]?.capabilities } })
  }
  if (pending.length) console.warn(`[image-models] 待适配 ${pending.length}: ${pending.slice(0, 12).join(", ")}`)
  const next = Object.create(null)
  for (const id of Object.keys(defaults)) {
    if (found.has(id)) next[id] = found.get(id)
    else if (Object.hasOwn(overrides, id)) next[id] = defaults[id]
  }
  for (const [id, definition] of found) next[id] = definition
  return next
}

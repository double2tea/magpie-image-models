import { createHash } from "node:crypto"

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/heic", "image/heif"])

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

export function errorResponse(status, message) {
  return jsonResponse({
    error: {
      message: String(message || "image request failed"),
      type: status >= 500 ? "api_error" : "invalid_request_error",
    },
  }, status)
}

export function safeMessage(error, secret = "") {
  let message = String(error?.message ?? error ?? "image request failed")
  if (secret) message = message.split(secret).join("[redacted]")
  return message.slice(0, 1000)
}

export function parseDataURI(value) {
  if (typeof value !== "string" || !value.startsWith("data:")) return null
  const comma = value.indexOf(",")
  if (comma < 0) return null
  const header = value.slice(5, comma)
  const payload = value.slice(comma + 1)
  const parts = header.split(";")
  const mime = (parts.shift() || "application/octet-stream").toLowerCase()
  if (!parts.includes("base64")) return null
  try {
    const bytes = Buffer.from(payload, "base64")
    return bytes.length ? { bytes: new Uint8Array(bytes), mime } : null
  } catch {
    return null
  }
}

export function dataURI(bytes, mime) {
  return `data:${mime || "application/octet-stream"};base64,${Buffer.from(bytes).toString("base64")}`
}

export function sniffMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png"
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp"
  return "application/octet-stream"
}

export function normalizeMime(value) {
  const mime = String(value || "").trim().toLowerCase()
  if (mime === "image/jpg") return "image/jpeg"
  return IMAGE_MIMES.has(mime) ? mime : ""
}

async function bytesOf(body) {
  if (body == null || body === "") return new Uint8Array()
  if (typeof body === "string") return new TextEncoder().encode(body)
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  if (typeof Blob !== "undefined" && body instanceof Blob) return new Uint8Array(await body.arrayBuffer())
  throw new Error("request body must be JSON or multipart form data")
}

function headerOf(headers, name) {
  if (!headers) return ""
  if (typeof headers.get === "function") return headers.get(name) || ""
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value[0] || "" : value || ""
  }
  return ""
}

export async function readImageRequest(requestURL, init = {}) {
  const path = new URL(String(requestURL), "http://magpie.local").pathname
  const headers = new Headers(init.headers || {})
  const contentType = headerOf(headers, "content-type").split(";")[0].trim().toLowerCase()
  let body = init.body
  if (body instanceof FormData) {
    const parsed = await formFiles(body)
    return { path, fields: parsed.fields, files: parsed.files }
  }
  if (contentType === "multipart/form-data") {
    const response = new Response(await bytesOf(body), { headers })
    let form
    try {
      form = await response.formData()
    } catch {
      throw Object.assign(new Error("request body must be multipart form data"), { status: 400 })
    }
    const parsed = await formFiles(form)
    return { path, fields: parsed.fields, files: parsed.files }
  }
  const text = new TextDecoder().decode(await bytesOf(body))
  let fields
  try {
    fields = text.trim() ? JSON.parse(text) : {}
  } catch {
    throw Object.assign(new Error("request body must be a JSON object"), { status: 400 })
  }
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    throw Object.assign(new Error("request body must be a JSON object"), { status: 400 })
  }
  return { path, fields, files: [] }
}

async function formFiles(form) {
  const files = []
  const fields = {}
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") {
      if (fields[name] === undefined) fields[name] = value
      else if (["image", "image[]", "images", "reference_images"].includes(name)) {
        fields[name] = [...listValue(fields[name]), ...listValue(value)]
      } else {
        throw Object.assign(new Error(`Duplicate image parameter: ${name}`), { status: 400 })
      }
      continue
    }
    const bytes = new Uint8Array(await value.arrayBuffer())
    files.push({
      field: name,
      name: value.name || "image",
      mime: normalizeMime(value.type) || sniffMime(bytes),
      bytes,
    })
  }
  return { files, fields }
}

export function requestFields(request) {
  return request.fields || {}
}

export function requestFiles(request) {
  return Array.isArray(request.files) ? request.files : []
}

export function fileByField(files, field) {
  return files.find((file) => file.field === field) || null
}

function listValue(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== "string") return [value]
  const text = value.trim()
  if (!text.startsWith("[")) return [value]
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [value]
  } catch {
    return [value]
  }
}

export function imageRefs(fields, files) {
  const refs = []
  for (const file of files) {
    if (["image", "image[]", "images", "reference_images"].includes(file.field)) {
      refs.push({ kind: "bytes", bytes: file.bytes, mime: file.mime, name: file.name })
    }
  }
  for (const key of ["images", "image", "image[]", "reference_images"]) {
    const value = fields[key]
    if (value === undefined) continue
    for (const item of listValue(value)) {
      if (typeof item === "string" && item.trim()) refs.push({ kind: "value", value: item })
      else if (item && typeof item.url === "string") refs.push({ kind: "value", value: item.url })
      else if (item && typeof item.image_url === "string") refs.push({ kind: "value", value: item.image_url })
      else if (item && typeof item.image_url?.url === "string") refs.push({ kind: "value", value: item.image_url.url })
      else throw Object.assign(new Error("Invalid reference image entry"), { status: 400 })
    }
  }
  return refs
}

export function maskFile(files) {
  return files.find((file) => file.field === "mask") || null
}

// This describes what the adapter consumes, independently of vendor capability limits.
export function validateRequestParameters({ fields, files, parameters, provider }) {
  const references = ["image", "image[]", "images", "reference_images"]
  const allowed = new Set(["model", "prompt", "size", "n", "response_format", ...references, ...parameters])
  for (const key of Object.keys(fields)) {
    if (!allowed.has(key)) {
      throw Object.assign(new Error(`${provider} does not map parameter ${key}`), { status: 400 })
    }
  }
  if (fields.response_format !== undefined && fields.response_format !== "b64_json") {
    throw Object.assign(new Error("response_format must be b64_json through this plugin"), { status: 400 })
  }
  for (const key of ["size", "quality", "background", "output_format", "aspect_ratio", "aspectRatio",
    "resolution", "image_size", "imageSize", "edit_precision"]) {
    if (fields[key] !== undefined && (typeof fields[key] !== "string" || !fields[key].trim())) {
      throw Object.assign(new Error(`${key} must be a non-empty string`), { status: 400 })
    }
  }
  if (fields.n !== undefined && !["number", "string"].includes(typeof fields.n)) {
    throw Object.assign(new Error("n must be a positive integer"), { status: 400 })
  }
  for (const file of files) {
    const mappedFile = references.includes(file.field) ||
      (["mask", "markup"].includes(file.field) && allowed.has(file.field))
    if (!mappedFile) {
      throw Object.assign(new Error(`${provider} does not map file parameter ${file.field}`), { status: 400 })
    }
  }
  for (const names of [["mask", "mask_url"], ["markup"]]) {
    const sources = names.filter((key) => fields[key] !== undefined).length +
      files.filter((file) => names.includes(file.field)).length
    if (sources > 1) throw Object.assign(new Error(`Supply ${names[0]} only once`), { status: 400 })
    for (const key of names) {
      if (fields[key] !== undefined && (typeof fields[key] !== "string" || !fields[key])) {
        throw Object.assign(new Error(`${key} must be a URL or data URI string`), { status: 400 })
      }
    }
  }
  for (const names of [["aspect_ratio", "aspectRatio"], ["resolution", "image_size", "imageSize"]]) {
    const values = names.filter((key) => fields[key] !== undefined).map((key) => String(fields[key]).toUpperCase())
    if (new Set(values).size > 1) {
      throw Object.assign(new Error(`Conflicting image parameters: ${names.join(", ")}`), { status: 400 })
    }
  }
}

export function sizeInfo(value) {
  const input = String(value ?? "").trim()
  const setting = /^(auto|[1-9]\d*(?:\.\d+)?:[1-9]\d*(?:\.\d+)?)@(auto|\d+(?:\.\d+)?K)$/i.exec(input)
  if (setting) {
    return {
      aspect: setting[1].toLowerCase() === "auto" ? undefined : setting[1],
      tier: setting[2].toLowerCase() === "auto" ? undefined : setting[2].toUpperCase(),
    }
  }
  if (/^[1-9]\d*(?:\.\d+)?:[1-9]\d*(?:\.\d+)?$/.test(input)) return { aspect: input, tier: undefined }
  if (/^\d+(?:\.\d+)?K$/i.test(input)) return { aspect: undefined, tier: input.toUpperCase() }
  const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(input)
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  if (!width || !height) return null
  const gcd = (a, b) => (b ? gcd(b, a % b) : a)
  const divisor = gcd(width, height)
  return {
    width,
    height,
    aspect: `${width / divisor}:${height / divisor}`,
    tier: Math.max(width, height) <= 1280 ? "1K" : Math.max(width, height) <= 2560 ? "2K" : "4K",
  }
}

export function validateImageRequest({
  provider, model, fields, files, capabilities, sizeMode, requestPath, parameters,
  refs,
}) {
  if (parameters) validateRequestParameters({ fields, files, parameters, provider })
  if (!capabilities) throw Object.assign(new Error(`unknown model for ${provider}: ${model}`), { status: 400 })
  if (typeof fields.prompt !== "string" || !fields.prompt.trim()) throw Object.assign(new Error("prompt must be a non-empty string"), { status: 400 })
  if (capabilities.promptMax != null && Array.from(fields.prompt).length > capabilities.promptMax) {
    throw Object.assign(new Error(`prompt exceeds ${capabilities.promptMax} characters`), { status: 400 })
  }
  const size = sizeInfo(fields.size)
  if (fields.size && fields.size !== "auto") {
    if (sizeMode === "aspect-resolution" && !size) {
      throw Object.assign(new Error("size must be pixels, an aspect ratio, a resolution tier or ratio@tier"), { status: 400 })
    }
    if (sizeMode === "pixels" && !size?.width) {
      throw Object.assign(new Error(`${provider} image size must be WIDTHxHEIGHT or auto`), { status: 400 })
    }
  }
  const explicitAspect = fields.aspect_ratio || fields.aspectRatio
  const explicitTier = fields.resolution || fields.image_size || fields.imageSize
  if ((size?.aspect && explicitAspect && size.aspect !== explicitAspect) ||
      (size?.tier && explicitTier && size.tier !== String(explicitTier).toUpperCase())) {
    throw Object.assign(new Error("size conflicts with explicit aspect ratio or resolution"), { status: 400 })
  }
  if (sizeMode === "pixels" && size?.width && capabilities.sizes?.length && !capabilities.sizes.includes(`${size.width}x${size.height}`)) {
    throw Object.assign(new Error(`Unsupported size for ${model}`), { status: 400 })
  }
  const aspect = explicitAspect || size?.aspect
  refs ??= imageRefs(fields, files)
  const hasMask = Boolean(fileByField(files, "mask") || fields.mask || fields.mask_url)
  const hasMarkup = Boolean(fileByField(files, "markup") || fields.markup)
  if (requestPath?.endsWith("/edits") && !refs.length) {
    throw Object.assign(new Error("Image editing requires reference images"), { status: 400 })
  }
  if (!capabilities.generate && !refs.length) {
    throw Object.assign(new Error(`${provider} model ${model} is an edit-only endpoint`), { status: 400 })
  }
  if (refs.length && !capabilities.edit) {
    throw Object.assign(new Error(`${provider} model ${model} does not support reference editing`), { status: 400 })
  }
  const referenceLimit = hasMask && capabilities.maskReferencesMax != null
    ? capabilities.maskReferencesMax
    : capabilities.maxReferences
  if (referenceLimit != null && refs.length > referenceLimit) {
    throw Object.assign(new Error(`${provider} model ${model} accepts at most ${referenceLimit} reference images`), { status: 400 })
  }
  if (hasMask && !capabilities.mask) {
    throw Object.assign(new Error(`${provider} model ${model} does not support mask editing`), { status: 400 })
  }
  if (hasMask && !refs.length) {
    throw Object.assign(new Error("mask editing requires a reference image"), { status: 400 })
  }
  if (hasMarkup && !capabilities.markup) {
    throw Object.assign(new Error(`${provider} model ${model} does not support markup editing`), { status: 400 })
  }
  if (hasMarkup && !refs.length) {
    throw Object.assign(new Error("markup editing requires a reference image"), { status: 400 })
  }
  if (hasMarkup && hasMask) {
    throw Object.assign(new Error("markup and mask cannot be combined"), { status: 400 })
  }
  for (const [field, capability] of [
    ["output_format", "outputFormats"],
    ["quality", "qualities"],
    ["background", "backgrounds"],
    ["edit_precision", "editPrecision"],
  ]) {
    if (!fields[field] || !Array.isArray(capabilities[capability])) continue
    const value = field === "output_format" ? String(fields[field]).toLowerCase() : String(fields[field])
    if (!capabilities[capability].includes(value)) {
      throw Object.assign(new Error(`${provider} model ${model} does not support ${field} ${fields[field]}`), { status: 400 })
    }
  }
  if (fields.enable_prompt_expansion !== undefined && capabilities.promptExpansion !== true) {
    throw Object.assign(new Error(`${provider} model ${model} does not support prompt expansion`), { status: 400 })
  }
  if (Array.isArray(capabilities.resolutions)) {
    const requested = String(fields.resolution || fields.image_size || fields.imageSize || size?.tier || "").toUpperCase()
    if (requested && !capabilities.resolutions.some((item) => String(item).toUpperCase() === requested)) {
      throw Object.assign(new Error(`${provider} model ${model} supports resolutions ${capabilities.resolutions.join(", ")}`), { status: 400 })
    }
  }
  if (Array.isArray(capabilities.aspectRatios)) {
    const requested = String(aspect || "")
    if (requested && !capabilities.aspectRatios.includes(requested)) {
      throw Object.assign(new Error(`${provider} model ${model} does not support aspect ratio ${requested}`), { status: 400 })
    }
  }
  if (fields.edit_precision === "high" && capabilities.omitAspectRatioWithHighPrecision && aspect) {
    throw Object.assign(new Error(`${provider} model ${model} requires omitting aspect_ratio with high edit precision`), { status: 400 })
  }
  if (hasMask && capabilities.omitAspectRatioWithMask && aspect) {
    throw Object.assign(new Error(`${provider} model ${model} requires omitting aspect_ratio with a mask`), { status: 400 })
  }
  if (fields.output_format && String(fields.output_format).toLowerCase() === "gif") {
    if (!capabilities.gif) throw Object.assign(new Error(`${provider} model ${model} does not support GIF output`), { status: 400 })
    if (refs.length) throw Object.assign(new Error("GIF output does not support reference images"), { status: 400 })
    if (fields.background === "transparent") throw Object.assign(new Error("GIF output does not support a transparent background"), { status: 400 })
    for (const [key, lower, upper] of [["frame_count", 2, 16], ["frame_duration_ms", 20, 2000]]) {
      if (fields[key] === undefined) continue
      const value = Number(fields[key])
      if (!Number.isInteger(value) || value < lower || value > upper) {
        throw Object.assign(new Error(`${key} must be an integer from ${lower} to ${upper}`), { status: 400 })
      }
    }
  } else if (fields.frame_count !== undefined || fields.frame_duration_ms !== undefined) {
    throw Object.assign(new Error("frame_count and frame_duration_ms require GIF output"), { status: 400 })
  }
  if (fields.background === "transparent" && fields.output_format && String(fields.output_format).toLowerCase() !== "png") {
    throw Object.assign(new Error("transparent background requires PNG output"), { status: 400 })
  }
  return { refs, size }
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    if (signal) {
      const abort = () => {
        clearTimeout(timer)
        reject(Object.assign(new Error("image request aborted"), { status: 499 }))
      }
      if (signal.aborted) abort()
      else signal.addEventListener("abort", abort, { once: true })
    }
  })
}

export async function pollUntil({ signal, deadline = Date.now() + 9 * 60 * 1000, interval = 2000, get, done, failed }) {
  for (;;) {
    if (signal?.aborted) throw Object.assign(new Error("image request aborted"), { status: 499 })
    const value = await get()
    if (done(value)) return value
    const failure = failed?.(value)
    if (failure) throw new Error(failure)
    if (Date.now() >= deadline) throw new Error("image task did not finish before the polling deadline")
    await sleep(interval, signal)
  }
}

export async function fetchBytes(url, headers = {}, signal) {
  const response = await fetch(url, { headers, redirect: "follow", signal })
  if (!response.ok) throw new Error(`image download returned HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const mime = normalizeMime(response.headers.get("content-type")) || sniffMime(bytes)
  return { bytes, mime }
}

export async function downloadAsBase64(url, headers = {}, signal) {
  if (url.startsWith("data:")) {
    const parsed = parseDataURI(url)
    if (!parsed) throw new Error("image result is not a valid data URI")
    return { b64_json: Buffer.from(parsed.bytes).toString("base64"), media_type: parsed.mime }
  }
  const { bytes, mime } = await fetchBytes(url, headers, signal)
  return { b64_json: Buffer.from(bytes).toString("base64"), media_type: mime }
}

export function imageModel(id, name, capabilities, mediaRequest) {
  const supported = {}
  for (const [field, key] of [["aspectRatios", "aspect_ratio"], ["resolutions", "resolution"], ["sizes", "size"], ["qualities", "quality"], ["backgrounds", "background"], ["outputFormats", "output_format"], ["editPrecision", "edit_precision"]]) {
    if (capabilities?.[field]?.length) supported[key] = { type: "enum", values: capabilities[field] }
  }
  if (capabilities?.edit === false) supported.input_references = { type: "range", min: 0, max: 0 }
  else if (Number.isInteger(capabilities?.maxReferences)) {
    supported.input_references = { type: "range", min: capabilities.generate === false ? 1 : 0, max: capabilities.maxReferences }
  }
  return {
    supported_parameters: supported,
    ...(mediaRequest ? { media_request: mediaRequest } : {}),
    name,
    reasoning: false,
    tool_call: false,
    attachment: true,
    modalities: { input: capabilities?.edit ? ["text", "image"] : ["text"], output: ["image"] },
    limit: { context: 0, output: 0 },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    variants: {},
    provider: { npm: "@ai-sdk/openai-compatible" },
    capabilities,
  }
}

export function imageProviderModels(catalog, api, current) {
  return Object.fromEntries(Object.entries(catalog).map(([id, model]) => [
    id, {
      ...current?.models?.[id],
      ...model,
      api: { id, url: api, npm: "@ai-sdk/openai-compatible" },
      capabilities: {
        ...model.capabilities,
        input: { text: true, image: model.capabilities?.edit === true },
        output: { image: true, text: false },
      },
    },
  ]))
}

export function createOpenAICompatibleImageProvider({
  id,
  name,
  base,
  definitions, discover, generate, label, labelZh, placeholder,
}) {
  const authLabel = label || `${name} API key`
  const authLabelZh = labelZh || authLabel
  return async function ImageProvider(_input, options = {}) {
    const api = typeof options.baseURL === "string" && options.baseURL ? options.baseURL : base
    const account = key => createHash("sha256").update(key).digest("hex")
    const cache = new Map()
    const catalog = rows => Object.fromEntries(Object.entries(rows).map(([modelId, m]) =>
      [modelId, imageModel(modelId, m.name, m.capabilities, { size: ["gpt", "openai"].includes(m.mode) ? "pixels" : "aspect-resolution" })]))
    const shared = { name, npm: "@ai-sdk/openai-compatible", api, models: catalog(definitions) }
    let latest = 0
    return {
      provider: {
        id,
        async models(current, { auth, signal } = {}) {
          if (auth?.type !== "api" || !auth.key) return imageProviderModels(catalog(definitions), api, current)
          const scope = account(auth.key)
          const version = ++latest
          const timeout = AbortSignal.timeout(12000)
          const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
          let next
          try {
            next = await discover({ api, key: auth.key, signal: deadline, defaults: definitions })
            deadline.throwIfAborted()
          } catch (error) {
            signal?.throwIfAborted()
            const saved = cache.get(scope)
            if (!saved) throw error
            console.warn(`[image-models] ${id} refresh failed, using last successful catalog`)
            const fallback = imageProviderModels(saved.models, api, current)
            fallback[Symbol.for("magpie.fellBack")] = true
            return fallback
          }
          const saved = cache.get(scope)
          if (saved?.version > version) return imageProviderModels(saved.models, api, current)
          const models = catalog(next)
          cache.set(scope, { version, models, definitions: next })
          // Magpie removes extension fields from /models. Design reads this live config.
          if (version === latest) {
            shared.models = models
            shared.mediaCatalogRefreshed = true
          }
          return imageProviderModels(models, api, current)
        },
      },
      config: async (cfg) => {
        cfg.provider ??= {}
        cfg.provider[id] = shared
      },
      auth: {
        provider: id,
        methods: [{
          type: "api",
          label: authLabel,
          labels: { zh: authLabelZh },
          ...(placeholder ? { placeholder } : {}),
        }],
        loader: async (getAuth) => ({
          baseURL: api,
          fetch: async (requestURL, init = {}) => {
            const auth = await getAuth()
            if (auth?.type !== "api" || !auth.key) return errorResponse(401, `${id} is not signed in`)
            try {
              return await generate({
                requestURL,
                init,
                key: auth.key,
                provider: id,
                definitions: cache.get(account(auth.key))?.definitions ?? definitions,
                base: api,
              })
            } catch (error) {
              return errorResponse(error?.status || 502, safeMessage(error, auth.key))
            }
          },
        }),
      },
    }
  }
}

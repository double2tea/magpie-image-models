import fs from "node:fs"
import path from "node:path"

import {
  createOpenAICompatibleImageProvider,
  dataURI,
  downloadAsBase64,
  errorResponse,
  fileByField,
  imageRefs,
  imageModel,
  imageProviderModels,
  jsonResponse,
  normalizeMime,
  parseDataURI,
  pollUntil,
  readImageRequest,
  requestFields,
  requestFiles,
  validateImageRequest,
} from "../common.mjs"
import { modelCapabilities, modelEntries } from "../catalog.mjs"
import { waveSpeedCapabilities } from "../wavespeed-schema.mjs"

const PROVIDER = "image-models/wavespeed"
const BASE = "https://api.wavespeed.ai"
const MODELS = modelEntries(PROVIDER).map(([id, name]) => [id, name, modelCapabilities(PROVIDER, id),
  { size: "aspect-resolution" }])

function endpointFor(model, hasImages, definitions) {
  const editModel = definitions[model]?.capabilities.editModel
  if (hasImages && editModel) return editModel
  return model
}

async function httpJSON(url, key, { method = "GET", body, signal } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  const text = await response.text()
  let value
  try {
    value = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`WaveSpeed returned HTTP ${response.status} with non-JSON output`)
  }
  if (!response.ok) throw new Error(`WaveSpeed returned HTTP ${response.status}: ${value.message || value.error?.message || "request failed"}`)
  if (value.code !== undefined && value.code !== 200) throw new Error(`WaveSpeed returned code ${value.code}: ${value.message || "request failed"}`)
  return value.data ?? value
}

async function upload(base, key, bytes, name, mime, signal) {
  const contentType = normalizeMime(mime) || "application/octet-stream"
  const ticket = await httpJSON(`${base}/api/v3/media/uploads`, key, {
    method: "POST",
    body: { filename: name || "image", size: bytes.length, content_type: contentType },
    signal,
  })
  const uploadURL = ticket.upload?.url
  const outputURL = ticket.download_url
  const headers = ticket.upload?.headers
  if (!uploadURL || !outputURL || !headers || typeof headers !== "object") throw new Error("WaveSpeed returned an invalid upload ticket")
  const response = await fetch(uploadURL, { method: "PUT", headers, body: bytes, signal })
  if (!response.ok) throw new Error(`WaveSpeed upload returned HTTP ${response.status}`)
  return outputURL
}

async function resolveRefs(refs, base, key, signal) {
  const out = []
  for (const ref of refs) {
    if (ref.kind === "bytes") {
      out.push(await upload(base, key, ref.bytes, ref.name, ref.mime, signal))
      continue
    }
    const value = String(ref.value || "")
    if (value.startsWith("https://")) {
      out.push(value)
      continue
    }
    const parsed = parseDataURI(value)
    if (parsed) {
      out.push(await upload(base, key, parsed.bytes, "reference", parsed.mime, signal))
      continue
    }
    if (value.startsWith("http://")) throw Object.assign(new Error("WaveSpeed requires HTTPS reference URLs"), { status: 400 })
    const file = path.resolve(value)
    if (!fs.existsSync(file)) throw Object.assign(new Error("reference image file does not exist"), { status: 400 })
    const bytes = new Uint8Array(fs.readFileSync(file))
    out.push(await upload(base, key, bytes, path.basename(file), mimeOf(file), signal))
  }
  return out
}

async function resolveImage(value, base, key, signal) {
  if (value == null || value === "") return ""
  const text = String(value)
  if (text.startsWith("https://")) return text
  const parsed = parseDataURI(text)
  if (parsed) return upload(base, key, parsed.bytes, "mask", parsed.mime, signal)
  if (text.startsWith("http://")) throw Object.assign(new Error("WaveSpeed requires HTTPS image URLs"), { status: 400 })
  const file = path.resolve(text)
  if (!fs.existsSync(file)) throw Object.assign(new Error("image file does not exist"), { status: 400 })
  return upload(base, key, new Uint8Array(fs.readFileSync(file)), path.basename(file), mimeOf(file), signal)
}

function mimeOf(file) {
  const ext = path.extname(file).toLowerCase()
  return ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif" })[ext] || "application/octet-stream"
}

function buildBody(model, fields, urls, size, capabilities) {
  const singularImage = capabilities.referenceStyle === "image"
  const body = { prompt: String(fields.prompt || "") }
  const aspect = fields.aspect_ratio || fields.aspectRatio || size?.aspect
  if (aspect) body.aspect_ratio = aspect
  const resolution = fields.resolution || fields.image_size || fields.imageSize || size?.tier
  if (resolution) body.resolution = String(resolution).toLowerCase()
  if (fields.output_format) body.output_format = String(fields.output_format).toLowerCase()
  if (fields.enable_prompt_expansion !== undefined) body.enable_prompt_expansion = fields.enable_prompt_expansion === true || fields.enable_prompt_expansion === "true"
  if (fields.quality) body.quality = fields.quality
  if (fields.background) body.background = fields.background
  if (fields.edit_precision) body.edit_precision = fields.edit_precision
  if (singularImage && urls.length) {
    body.image = urls[0]
    if (urls.length > 1) body.reference_images = urls.slice(1)
  } else if (urls.length) {
    body.images = urls
  }
  return body
}

function outputURLs(value) {
  const rows = Array.isArray(value.outputs) ? value.outputs : []
  return rows.map((row) => typeof row === "string" ? row : row?.url).filter(Boolean)
}

async function generate({ requestURL, init, key, provider, base, definitions }) {
  const request = await readImageRequest(requestURL, init)
  if (!request.path.endsWith("/images/generations") && !request.path.endsWith("/images/edits")) {
    return errorResponse(404, `${provider} serves only /images/generations and /images/edits`)
  }
  if ((init.method || "POST").toUpperCase() !== "POST") return errorResponse(405, "use POST to generate an image")
  const fields = requestFields(request)
  if (fields.enable_prompt_expansion !== undefined &&
      ![true, false, "true", "false"].includes(fields.enable_prompt_expansion)) {
    return errorResponse(400, "enable_prompt_expansion must be a boolean")
  }
  if (fields.n !== undefined && Number(fields.n) !== 1) return errorResponse(400, "WaveSpeed supports one image per request through this plugin")
  if (fields.complexity) return errorResponse(400, "WaveSpeed does not support the Magpie complexity parameter through this plugin")
  const requestedModel = String(fields.model || "").trim()
  if (!definitions[requestedModel]) return errorResponse(400, `choose one of the ${provider} models`)
  const files = requestFiles(request)
  const refs = imageRefs(fields, files)
  const model = endpointFor(requestedModel, refs.length > 0, definitions)
  const capabilities = definitions[model]?.capabilities
  if (fields.edit_precision && !capabilities.editPrecision) {
    return errorResponse(400, `${provider} model ${model} does not support edit_precision`)
  }
  if (fields.edit_precision && capabilities.generate && !refs.length) {
    return errorResponse(400, "edit_precision requires a reference image")
  }
  const { size } = validateImageRequest({ provider, model, fields, files, refs, capabilities,
    sizeMode: "aspect-resolution", requestPath: request.path,
    parameters: ["aspect_ratio", "aspectRatio", "resolution", "image_size", "imageSize",
      "quality", "background", "output_format", "mask", "mask_url", "edit_precision", "enable_prompt_expansion"] })
  const resolution = fields.resolution || fields.image_size || fields.imageSize || size?.tier
  const mask = fileByField(files, "mask")
  const maskedSize = capabilities.omitAspectRatioWithMask && (mask || fields.mask || fields.mask_url)
  const preciseSize = capabilities.omitAspectRatioWithHighPrecision && fields.edit_precision === "high"
  if (resolution && (maskedSize || preciseSize)) {
    return errorResponse(400, "resolution cannot be applied with a mask or high edit precision")
  }
  const urls = await resolveRefs(refs, base, key, init.signal)
  const body = buildBody(model, fields, urls, size, capabilities)
  if (mask) body.mask_url = await resolveImage(dataURI(mask.bytes, mask.mime), base, key, init.signal)
  else if (fields.mask_url || fields.mask) body.mask_url = await resolveImage(fields.mask_url || fields.mask, base, key, init.signal)
  const submitted = await httpJSON(`${base}/api/v3/${model}`, key, { method: "POST", body, signal: init.signal })
  const taskId = submitted.id
  if (!taskId) throw new Error("WaveSpeed returned no prediction id")
  const result = await pollUntil({
    signal: init.signal,
    get: () => httpJSON(`${base}/api/v3/predictions/${encodeURIComponent(taskId)}/result`, key, { signal: init.signal }),
    done: (value) => String(value.status || "").toLowerCase() === "completed",
    failed: (value) => ["failed", "cancelled", "canceled", "timeout", "deleted"].includes(String(value.status || "").toLowerCase())
      ? String(value.error || value.status)
      : "",
  })
  const urlsOut = outputURLs(result)
  if (!urlsOut.length) throw new Error("WaveSpeed completed without an image output")
  const data = []
  for (const url of urlsOut) data.push(await downloadAsBase64(url, {}, init.signal))
  return jsonResponse({ created: Math.floor(Date.now() / 1000), data })
}

export async function WaveSpeedImages(input, options = {}) {
  let definitions = Object.fromEntries(MODELS.map(([id, name, capabilities]) => [id, { name, capabilities }]))
  const custom = options.models ?? {}
  if (!custom || typeof custom !== "object" || Array.isArray(custom)) throw new Error("models must map model IDs to capability definitions")
  for (const [id, value] of Object.entries(custom)) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        value.capabilities !== undefined && (!value.capabilities || typeof value.capabilities !== "object" || Array.isArray(value.capabilities))) {
      throw new Error(`Invalid WaveSpeed model override: ${id}`)
    }
  }
  function override(models) {
    for (const [id, value] of Object.entries(custom)) {
      if (!models[id]) throw new Error(`WaveSpeed model requires a verified request schema: ${id}`)
      models[id] = { ...models[id], ...value, capabilities: { ...models[id].capabilities, ...value.capabilities } }
    }
    return models
  }
  definitions = override(definitions)
  const api = options.baseURL || BASE
  const plugin = await createOpenAICompatibleImageProvider({
    id: PROVIDER, name: "WaveSpeed Images", base: BASE,
    models: Object.entries(definitions).map(([id, model]) => [id, model.name, model.capabilities, { size: "aspect-resolution" }]),
    generate: (request) => generate({ ...request, definitions }),
    label: "WaveSpeed API key", labelZh: "WaveSpeed API Key", placeholder: "wsk_…",
  })(input, options)
  plugin.provider = {
    id: PROVIDER,
    models: async (current, { auth, signal } = {}) => {
      if (auth?.type !== "api" || !auth.key) throw new Error("WaveSpeed must be signed in to discover model capabilities")
      const rows = await httpJSON(`${api}/api/v3/models`, auth.key, { signal })
      if (!Array.isArray(rows)) throw new Error("WaveSpeed returned no model schema list")
      const next = {}
      const excluded = []
      for (const row of rows) {
        if (!["text-to-image", "image-to-image"].includes(row.type)) continue
        const id = row.model_id
        if (typeof id !== "string" || !id || /[\s?#]/.test(id)) continue
        try {
          next[id] = { name: row.name || id, capabilities: waveSpeedCapabilities(row, definitions[id]?.capabilities) }
        } catch (error) {
          excluded.push(`${id}: ${error.message}`)
        }
      }
      // Preserve catalog order and labels only for routes verified in this refresh.
      const maintained = {}
      for (const [id, name, capabilities] of MODELS) {
        if (!Object.hasOwn(next, id)) continue
        next[id].name = name
        maintained[id] = next[id]
        const target = capabilities.editModel
        if (target && next[target]) {
          Object.assign(next[id].capabilities, { edit: true, editModel: target,
            maxReferences: next[target].capabilities.maxReferences })
        }
      }
      if (!Object.keys(next).length) throw new Error("WaveSpeed returned no compatible image schemas")
      if (excluded.length) console.warn(`[image-models] excluded ${excluded.length} unsupported WaveSpeed schemas: ${excluded.slice(0, 3).join("; ")}`)
      definitions = override({ ...maintained, ...next })
      const catalog = Object.fromEntries(Object.entries(definitions).map(([id, model]) =>
        [id, imageModel(id, model.name, model.capabilities, { size: "aspect-resolution" })]))
      return imageProviderModels(catalog, api, current)
    },
  }
  return plugin
}

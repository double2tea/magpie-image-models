import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { RightImageGemini, WaveSpeedImages } from "./index.mjs"

const design = process.env.DESIGN_CONTRACT_ROOT
test("Design understands plugin metadata when supplied directly", { skip: !design }, async () => {
  const { discoverMedia } = await import(pathToFileURL(path.join(design, "media-sync.mjs")))
  const { mediaCapability, mediaSpec } = await import(pathToFileURL(path.join(design, "media-capabilities.mjs")))
  const schemas = JSON.parse(readFileSync(new URL("./test-fixtures/wavespeed-models.json", import.meta.url))).data
  const plugin = await WaveSpeedImages({}, {})
  const original = globalThis.fetch
  let submitted
  try {
    globalThis.fetch = async () => Response.json({ data: schemas })
    const models = await plugin.provider.models({}, { auth: { type: "api", key: "fixture" } })
    const right = await RightImageGemini({}, {})
    const rightModels = await right.provider.models()
    const providers = {
      "image-models/wavespeed": { models },
      "image-models/rightimage": { models: rightModels },
    }
    const data = Object.entries(providers).flatMap(([provider, value]) => Object.entries(value.models).map(([id, model]) =>
      ({ ...model, id: `${provider}/${id}`, kind: "image" })))
    globalThis.fetch = async () => Response.json({ data })
    const discovered = await discoverMedia({ baseURL: "http://gateway.test/v1", key: "fixture" }, {}, providers)
    const model = discovered.find((entry) => entry.ref === "image-models/wavespeed/minimax/h3-image/edit")
    const capability = mediaCapability(model)
    const spec = mediaSpec(capability)
    assert.deepEqual(spec.references.image, { min: 1, max: 16 })
    assert.ok(spec.params.find((entry) => entry.key === "resolution").enum.includes("4K"))
    const source = readFileSync(path.join(design, "media.adapter.js"), "utf8")
      .replace("const capability = null", `const capability = ${JSON.stringify(capability)}`)
    const adapter = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)
    const request = { type: "image", model: model.ref, prompt: "test",
      images: [{ dataUrl: "https://cdn.test/ref.png" }], params: { aspect_ratio: "16:9", resolution: "4K" } }
    const submission = adapter.buildSubmit(request)
    assert.equal(submission.body.size, "16:9@4K")
    assert.throws(() => adapter.buildSubmit({ ...request, images: Array(17).fill(request.images[0]) }), /参考图数量/)
    globalThis.fetch = async (url, init) => {
      if (init?.body) {
        submitted = JSON.parse(init.body)
        return Response.json({ data: { id: "task" } })
      }
      if (String(url).endsWith("/result")) return Response.json({ data: { status: "completed", outputs: ["https://cdn.test/result.png"] } })
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "content-type": "image/png" } })
    }
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "fixture" }))
    const response = await loader.fetch(`http://gateway.test/v1${submission.path}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...submission.body, model: "minimax/h3-image/edit" }),
    })
    assert.equal(response.status, 200)
    assert.equal(submitted.resolution, "4k")
    assert.equal(submitted.aspect_ratio, "16:9")
    assert.deepEqual(submitted.images, ["https://cdn.test/ref.png"])
    const unknown = discovered.find((entry) => entry.ref.endsWith("/gpt-image-2.6-flare"))
    assert.equal(unknown.parameters.input_references, undefined)
  } finally { globalThis.fetch = original }
})

test("shared config delivers refreshed and newly discovered WaveSpeed capabilities through host filtering", { skip: !design }, async () => {
  const { discoverMedia } = await import(pathToFileURL(path.join(design, "media-sync.mjs")))
  const schemas = JSON.parse(readFileSync(new URL("./test-fixtures/wavespeed-models.json", import.meta.url))).data
  const plugin = await WaveSpeedImages({}, {})
  const cfg = {}
  await plugin.config(cfg)
  const changed = structuredClone(schemas.find((row) => row.model_id === "minimax/h3-image/edit"))
  changed.api_schema.api_schemas[0].request_schema.properties.images.maxItems = 2
  const fresh = structuredClone(changed)
  fresh.model_id = "new-vendor/example-image-edit"
  fresh.api_schema.api_schemas[0].api_path = `/api/v3/${fresh.model_id}`
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => Response.json({ data: [changed, fresh] })
    const models = await plugin.provider.models({}, { auth: { type: "api", key: "fixture" } })
    assert.equal(models[changed.model_id].supported_parameters.input_references.max, 2)
    // The host filters extensions from /models, leaving only the shared config.
    const data = Object.keys(models).map((id) => ({ id: `image-models/wavespeed/${id}`, kind: "image" }))
    globalThis.fetch = async () => Response.json({ data })
    const discovered = await discoverMedia({ baseURL: "http://gateway.test/v1", key: "fixture" }, {}, cfg.provider)
    const existing = discovered.find((entry) => entry.ref.endsWith(`/${changed.model_id}`))
    const added = discovered.find((entry) => entry.ref.endsWith(`/${fresh.model_id}`))
    assert.equal(existing.parameters.input_references.max, 2)
    assert.deepEqual(added.parameters.input_references, { type: "range", min: 1, max: 2 })
    assert.equal(added.mediaRequest.size, "aspect-resolution")
  } finally { globalThis.fetch = original }
})

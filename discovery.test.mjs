import assert from "node:assert/strict"
import test from "node:test"
import { RightImageGemini, TwelveAIImages } from "./index.mjs"

const auth = { type: "api", key: "fixture" }
const gemini = "gemini-nano-banana-4"
const gpt = "gpt-image-2.7-flare"
const entry = { id: gemini, supported_endpoint_types: ["gemini", "openai"],
  supported_parameters: { input_references: { type: "range", min: 0, max: 5 }, resolution: { type: "enum", values: ["2K"] } },
  capabilities: { maxReferences: 3 } }
const send = (loader, model, fields = {}) => loader.fetch("https://fixture.test/v1/images/generations", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, prompt: "fixture", ...fields }),
})

for (const factory of [RightImageGemini, TwelveAIImages]) {
  test(`${factory.name} discovers, submits, updates and withdraws compatible families`, async t => {
    const plugin = await factory({}, { baseURL: "https://upstream.test" })
    const cfg = {}
    await plugin.config(cfg)
    const loader = await plugin.auth.loader(async () => auth)
    const right = factory === RightImageGemini
    const calls = [], messages = []
    let data = [entry, { id: gpt, supported_endpoint_types: ["image-generation"] }, { id: "gemini-3-pro-image-count" },
      { id: "gemini-4-neon" }, { id: "seedance-2.5" }, { id: "gemini-2.5-flash-image" },
      { id: "unsupported-image", supported_endpoint_types: ["image-generation"] },
      { id: "gemini-5-flash-image", supported_endpoint_types: ["anthropic"] }]
    t.mock.method(console, "warn", msg => messages.push(msg))
    t.mock.method(globalThis, "fetch", async (url, init) => {
      const path = new URL(url).pathname
      if (path === "/v1/models") {
        assert.equal(init.headers.authorization, "Bearer fixture")
        assert.equal(init.redirect, "error")
        return Response.json({ data })
      }
      if (init.body) {
        calls.push({ path, body: JSON.parse(init.body) })
        return Response.json({ task_id: "abc" })
      }
      if (path === "/out.png") return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "content-type": "image/png" } })
      const output = "https://cdn.test/out.png"
      return Response.json({ status: "completed", outputs: [output], candidates: [{ content: { parts: [{ text: output }] } }], data: [{ url: output }] })
    })
    const refresh = () => plugin.provider.models({}, { auth })
    const models = await refresh()
    assert.deepEqual(Object.keys(models), [gemini, gpt, "gemini-2.5-flash-image"])
    assert.ok(messages.some(s => s.includes("待适配") && s.includes("unsupported-image")))
    const shared = cfg.provider[plugin.auth.provider]
    assert.equal(shared.models[gemini].supported_parameters.input_references.max, 3)
    assert.equal(shared.models["gemini-2.5-flash-image"].supported_parameters.resolution, undefined)
    assert.equal((await send(loader, gemini, { size: "16:9@4K" })).status, 400)
    assert.equal((await send(loader, gemini, { images: Array(4).fill("https://cdn.test/a.png") })).status, 400)
    assert.equal(calls.length, 0)
    assert.equal((await send(loader, gemini, { size: "16:9@2K" })).status, 200)
    assert.equal((await send(loader, gpt, { size: "1024x1024" })).status, 200)
    assert.equal(calls[0].path, right ? `/v1beta/models/${gemini}:generateContent` : "/v1/task/submit")
    assert.equal(right ? calls[0].body.generationConfig.imageConfig.imageSize : calls[0].body.input.image_size, "2K")
    assert.equal(calls[1].body.model, gpt)
    assert.equal((right ? calls[1].body : calls[1].body.input).size, "1024x1024")
    data = [{ id: gemini, capabilities: { edit: false } }]
    await refresh()
    assert.equal(shared.models[gemini].supported_parameters.input_references.max, 0)
    assert.equal(shared.models[gpt], undefined)
    assert.equal((await send(loader, gpt)).status, 400)
    assert.equal(calls.length, 2)
  })
}

test("refresh failures preserve the last good list for this credential only, abort never publishes", async t => {
  const plugin = await TwelveAIImages({})
  const cfg = {}
  await plugin.config(cfg)
  let reply = () => Response.json({ data: [entry] })
  t.mock.method(globalThis, "fetch", async () => reply())
  const refresh = (credential = auth, signal) => plugin.provider.models({}, { auth: credential, signal })
  await refresh()
  for (const failure of [() => new Response("", { status: 503 }), () => Response.json({ data: [] }),
    () => Response.json({ has_more: true, data: [{ id: gpt }] }), () => Response.json({ data: [{}] })]) {
    reply = failure
    const result = await refresh()
    assert.equal(result[Symbol.for("magpie.fellBack")], true)
    assert.deepEqual(Object.keys(result), [gemini])
  }
  await assert.rejects(refresh({ type: "api", key: "other" }))
  const other = await plugin.auth.loader(async () => ({ type: "api", key: "other" }))
  assert.equal((await send(other, gemini)).status, 400)
  reply = () => Response.json({ data: [{ id: gpt }] })
  await assert.rejects(refresh(auth, AbortSignal.abort()), { name: "AbortError" })
  assert.deepEqual(Object.keys(cfg.provider[plugin.auth.provider].models), [gemini])
  assert.deepEqual(Object.keys(await refresh()), [gpt])
})

test("late replies cannot resurrect withdrawn models or erase Right Code custom routes", async t => {
  const plugin = await RightImageGemini({}, { models: { manual: { mode: "gemini", name: "Manual", capabilities: { generate: true, edit: false } } } })
  const { promise, resolve } = Promise.withResolvers()
  let first = true
  t.mock.method(globalThis, "fetch", async () => {
    if (first) { first = false; await promise; return Response.json({ data: [entry] }) }
    return Response.json({ data: [{ id: gpt }] })
  })
  const slow = plugin.provider.models({}, { auth })
  assert.deepEqual(Object.keys(await plugin.provider.models({}, { auth })), ["manual", gpt])
  resolve()
  assert.deepEqual(Object.keys(await slow), ["manual", gpt])
})

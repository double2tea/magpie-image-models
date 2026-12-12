import assert from "node:assert/strict"
import test from "node:test"
import { RightImageGemini, TwelveAIImages } from "./index.mjs"

const model = "gemini-nano-banana-3"
const image = "data:image/png;base64,iVBORw=="
for (const factory of [RightImageGemini, TwelveAIImages]) {
  test(`${factory.name} exposes Nano Banana 3 and forwards generation and edit parameters`, async t => {
    const twelve = factory === TwelveAIImages
    const plugin = await factory({}, {})
    const config = { provider: {} }
    await plugin.config(config)
    const row = config.provider[plugin.auth.provider].models[model]
    assert.equal(row.name, "Nano Banana 3")
    assert.equal(row.media_request.size, "aspect-resolution")
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "fixture" }))
    const original = globalThis.fetch
    t.after(() => { globalThis.fetch = original })
    const tier = twelve ? "8K" : "4K"
    const calls = []
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname
      if (init?.body) {
        calls.push({ path, body: JSON.parse(init.body) })
        return Response.json({ task_id: "task" })
      }
      if (path === "/result.png") {
        assert.equal(new Headers(init.headers).has("authorization"), false)
        return new Response(Buffer.from("iVBORw==", "base64"), { headers: { "content-type": "image/png" } })
      }
      const output = "https://cdn.test/result.png"
      return Response.json(twelve ? { status: "completed", outputs: [output] } :
        { candidates: [{ content: { parts: [{ text: output }] } }] })
    }
    assert.equal(row.supported_parameters.input_references.max, 14)
    for (const count of [0, 1, 14]) {
      const edit = count > 0
      const response = await loader.fetch(`https://plugin.test/v1/images/${edit ? "edits" : "generations"}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, prompt: "fixture", size: `16:9@${tier}`, n: 1,
          ...(count ? { images: Array(count).fill({ image_url: image }) } : {}) }),
      })
      const data = await response.json()
      assert.equal(response.status, 200, data.error?.message)
      assert.ok(data.data[0].b64_json)
      const { body, path } = calls.at(-1)
      if (twelve) {
        assert.equal(path, "/v1/task/submit")
        assert.equal(body.model, model)
        assert.equal(body.input.image_size, tier)
        assert.equal(body.input.aspect_ratio, "16:9")
        assert.equal(body.input.images?.length ?? 0, count)
      } else {
        assert.equal(path, `/v1beta/models/${model}:generateContent`)
        assert.equal(body.generationConfig.imageConfig.imageSize, tier)
        assert.equal(body.generationConfig.imageConfig.aspectRatio, "16:9")
        assert.equal(body.contents[0].parts.filter(part => part.inline_data).length, count)
      }
    }
    const post = (path, body) => loader.fetch(`https://plugin.test${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })
    const tooMany = await post("/v1/images/edits", { model, prompt: "fixture", images: Array(15).fill({ image_url: image }) })
    assert.equal(tooMany.status, 400)
    assert.match((await tooMany.json()).error.message, /14/)
    assert.equal(calls.length, 3)
    if (!twelve) {
      const native = `/v1beta/models/${model}:generateContent`
      const parts = Array(7).fill({ inlineData: { mimeType: "image/png", data: "iVBORw==" } })
      const contents = [{ parts }, { parts }]
      assert.equal((await post(native, { contents })).status, 200)
      assert.deepEqual(calls.at(-1).body.contents, contents)
      contents.push({ parts: [{ fileData: { fileUri: "https://fixture.test/15.png" } }] })
      assert.equal((await post(native, { contents })).status, 400)
      assert.equal((await post("/v1/images/generations", { model, prompt: "fixture", n: 2 })).status, 400)
      assert.equal(calls.length, 4)
    }
  })
}

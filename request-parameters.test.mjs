import assert from "node:assert/strict"
import test from "node:test"

import { RightImageGemini, TwelveAIImages } from "./index.mjs"
import { readImageRequest, validateRequestParameters } from "./common.mjs"

function request(body) {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
}

test("unmapped explicit image parameters fail before any paid or upload request", async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error("must not submit") }
  try {
    for (const factory of [RightImageGemini, TwelveAIImages]) {
      const plugin = await factory({}, {})
      const loader = await plugin.auth.loader(async () => ({ type: "api", key: "fixture" }))
      for (const [model, fields] of [
        ["gemini-nano-banana-2.1", { output_format: "webp" }],
        ["gemini-nano-banana-2.1", { quality: "high" }],
        ["gpt-image-2.6-flare", { resolution: "2K" }],
        ["gpt-image-2.6-flare", { aspect_ratio: "16:9" }],
        ["gpt-image-2.6-flare", { seed: 42 }],
        ["gpt-image-2.6-flare", { response_format: "url" }],
        ["gpt-image-2.6-flare", { quality: null }],
        ["gpt-image-2.6-flare", { n: true }],
        ["gemini-nano-banana-2.1", { size: "1:1@1K", resolution: "2K" }],
        ["gemini-nano-banana-2.1", { images: null }],
      ]) {
        const response = await loader.fetch("https://plugin.test/v1/images/generations",
          request({ model, prompt: "test", ...fields }))
        assert.equal(response.status, 400, `${factory.name}: ${JSON.stringify(fields)}`)
        assert.match((await response.json()).error.message, new RegExp(Object.keys(fields)[0] === "images" ? "image" : Object.keys(fields)[0], "i"))
      }
      const form = new FormData()
      form.set("model", "gpt-image-2.6-flare")
      form.set("prompt", "test")
      form.set("unknown_reference", new Blob(["image"]), "image.png")
      assert.equal((await loader.fetch("https://plugin.test/v1/images/generations", { method: "POST", body: form })).status, 400)
    }
    assert.equal(calls, 0)
  } finally { globalThis.fetch = original }
})

test("multipart reference repetition is retained and scalar or mask duplication is rejected", async () => {
  const form = new FormData()
  form.append("image[]", "https://cdn.test/1.png")
  form.append("image[]", "https://cdn.test/2.png")
  const parsed = await readImageRequest("https://plugin.test/v1/images/edits", { body: form })
  assert.deepEqual(parsed.fields["image[]"], ["https://cdn.test/1.png", "https://cdn.test/2.png"])
  form.append("quality", "low")
  form.append("quality", "high")
  await assert.rejects(readImageRequest("https://plugin.test/v1/images/edits", { body: form }), /Duplicate image parameter: quality/)
  for (const fields of [
    { mask: "https://cdn.test/mask1.png", mask_url: "https://cdn.test/mask2.png" },
    { aspect_ratio: "16:9", aspectRatio: "1:1" },
    { resolution: "2K", imageSize: "4K" },
    { markup: { image_url: "https://cdn.test/markup.png" } },
  ]) {
    assert.throws(() => validateRequestParameters({
      provider: "fixture", fields, files: [],
      parameters: ["mask", "mask_url", "markup", "aspect_ratio", "aspectRatio", "resolution", "imageSize"],
    }), /only once|Conflicting|string/)
  }
  assert.throws(() => validateRequestParameters({
    provider: "fixture", fields: {}, files: [{ field: "mask" }, { field: "mask" }], parameters: ["mask"],
  }), /only once/)
})

test("mapped GPT controls and b64_json response requests survive both providers", async () => {
  for (const factory of [RightImageGemini, TwelveAIImages]) {
    const plugin = await factory({}, {})
    const loader = await plugin.auth.loader(async () => ({ type: "api", key: "fixture" }))
    const original = globalThis.fetch
    let submitted
    globalThis.fetch = async (url, init) => {
      if (init?.body) {
        submitted = JSON.parse(init.body)
        return Response.json({ id: "task", task_id: "task" })
      }
      if (String(url).startsWith("https://cdn.test")) {
        return new Response(Buffer.from("iVBORw==", "base64"), { headers: { "content-type": "image/png" } })
      }
      return Response.json(factory === TwelveAIImages
        ? { status: "completed", outputs: ["https://cdn.test/out.png"] }
        : { data: [{ url: "https://cdn.test/out.png" }] })
    }
    try {
      const response = await loader.fetch("https://plugin.test/v1/images/generations", request({
        model: "gpt-image-2.6-flare", prompt: "test", size: "1536 × 1024",
        quality: "high", background: "auto", output_format: "PNG", n: 1, response_format: "b64_json",
      }))
      assert.equal(response.status, 200)
      assert.ok((await response.json()).data[0].b64_json)
      const body = submitted.input ?? submitted
      for (const [key, value] of Object.entries({
        size: "1536x1024", quality: "high", background: "auto", output_format: "png", n: 1,
      })) assert.equal(body[key], value)
    } finally { globalThis.fetch = original }
  }
})

test("native Gemini keeps explicit native configuration and refuses conflicting async", async () => {
  const plugin = await RightImageGemini({}, {})
  const loader = await plugin.auth.loader(async () => ({ type: "api", key: "fixture" }))
  const original = globalThis.fetch
  let submitted
  globalThis.fetch = async (url, init) => {
    if (init?.body) {
      submitted = JSON.parse(init.body)
      return Response.json({ task_id: "task" })
    }
    if (String(url).startsWith("https://cdn.test")) {
      return new Response(Buffer.from("iVBORw==", "base64"), { headers: { "content-type": "image/png" } })
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: "https://cdn.test/out.png" }] } }] })
  }
  try {
    const body = {
      contents: [{ parts: [{ text: "test" }] }],
      generationConfig: { temperature: 0.4, imageConfig: { imageSize: "2K", aspectRatio: "16:9" } },
      safetySettings: [{ category: "fixture", threshold: "fixture" }],
    }
    const url = "https://plugin.test/v1beta/models/gemini-nano-banana-2.1:generateContent"
    assert.equal((await loader.fetch(url, request(body))).status, 200)
    assert.deepEqual(submitted, { ...body, async: true })
    assert.equal((await loader.fetch(url, request({ ...body, async: false }))).status, 400)
  } finally { globalThis.fetch = original }
})

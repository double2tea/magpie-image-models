import { RightImageGemini as rightImage } from "./providers/rightimage.mjs"
import { TwelveAIImages as twelveAI } from "./providers/twelveai.mjs"
import { WaveSpeedImages as waveSpeed } from "./providers/wavespeed.mjs"

import { CATALOG } from "./catalog.mjs"

// Magpie passes the same options to every provider exported by this package.
function modelOptions(options, provider) {
  const { models, onlyProvider } = options
  if (onlyProvider || !models || typeof models !== "object" || Array.isArray(models)) return options
  const entries = Object.entries(models).filter(([id, model]) => {
    if (Object.hasOwn(CATALOG.providers[provider].models, id)) return true
    if (provider === "image-models/rightimage") return !Object.hasOwn(CATALOG.providers["image-models/wavespeed"].models, id)
    return !Object.hasOwn(CATALOG.providers["image-models/rightimage"].models, id) && !["openai", "gemini"].includes(model?.mode)
  })
  return { ...options, models: Object.fromEntries(entries) }
}

export function RightImageGemini(input, options = {}) {
  const id = "image-models/rightimage"
  return options.onlyProvider && options.onlyProvider !== id ? {} : rightImage(input, modelOptions(options, id))
}

export function TwelveAIImages(input, options = {}) {
  return options.onlyProvider && options.onlyProvider !== "image-models/twelveai" ? {} : twelveAI(input, options)
}

export function WaveSpeedImages(input, options = {}) {
  const id = "image-models/wavespeed"
  return options.onlyProvider && options.onlyProvider !== id ? {} : waveSpeed(input, modelOptions(options, id))
}

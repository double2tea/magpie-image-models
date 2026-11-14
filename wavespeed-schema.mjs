// Only translate the request protocol implemented by this plugin.
export function waveSpeedCapabilities(row, previous) {
  const run = row?.api_schema?.api_schemas?.find((entry) =>
    entry.type === "model_run" && entry.method === "POST" &&
    entry.server === "https://api.wavespeed.ai" && entry.api_path === `/api/v3/${row.model_id}`)
  const schema = run?.request_schema
  const properties = schema?.properties
  if (!properties || schema.type !== "object" || schema.additionalProperties !== false ||
      properties.prompt?.type !== "string") throw new Error(`Missing WaveSpeed request schema: ${row?.model_id}`)
  const schemaKeys = new Set(["type", "properties", "required", "additionalProperties", "allOf", "title", "description"])
  if (Object.keys(schema).some((key) => !schemaKeys.has(key) && !key.startsWith("x-"))) {
    throw new Error(`Unsupported WaveSpeed schema constraint: ${row.model_id}`)
  }
  const allowed = new Set(["prompt", "images", "image", "reference_images", "mask_url", "aspect_ratio",
    "resolution", "output_format", "quality", "background", "edit_precision", "enable_prompt_expansion"])
  if (Object.keys(properties).some((key) => !allowed.has(key)) ||
      (schema.required ?? []).some((key) => !["prompt", "images", "image"].includes(key))) {
    throw new Error(`Unsupported WaveSpeed request protocol: ${row.model_id}`)
  }
  if ((properties.images && properties.images.type !== "array") ||
      (properties.image && properties.image.type !== "string") ||
      (properties.images && properties.image) ||
      (properties.reference_images && !properties.image)) {
    throw new Error(`Unsupported WaveSpeed reference schema: ${row.model_id}`)
  }
  if (properties.output_format?.enum?.some((format) => !["png", "jpeg", "webp"].includes(format)) ||
      row.model_id.includes("text-to-vector")) {
    throw new Error(`Unsupported WaveSpeed output protocol: ${row.model_id}`)
  }
  const caps = { ...previous, referenceStyle: properties.image ? "image" : "images" }
  delete caps.editModel
  for (const [field, key] of [["aspectRatios", "aspect_ratio"], ["resolutions", "resolution"],
    ["outputFormats", "output_format"], ["qualities", "quality"], ["backgrounds", "background"],
    ["editPrecision", "edit_precision"]]) {
    const property = properties[key]
    if (property && (!Array.isArray(property.enum) || !property.enum.length ||
        !property.enum.every((value) => typeof value === "string" && value))) {
      throw new Error(`Unsupported WaveSpeed parameter schema: ${key}`)
    }
    caps[field] = property ? property.enum.map((value) => key === "resolution" ? value.toUpperCase() : value) : []
  }
  if (caps.resolutions.some((value) => !/^\d+(?:\.\d+)?K$/.test(value)) ||
      caps.aspectRatios.some((value) => !/^[1-9]\d*(?:\.\d+)?:[1-9]\d*(?:\.\d+)?$/.test(value)) ||
      (properties.images?.minItems ?? 1) > 1) {
    throw new Error(`Unsupported WaveSpeed size or reference mapping: ${row.model_id}`)
  }
  caps.generate = !(schema.required ?? []).some((key) => ["image", "images"].includes(key))
  caps.promptMax = Number.isInteger(properties.prompt.maxLength) ? properties.prompt.maxLength : null
  caps.edit = Boolean(properties.image || properties.images)
  caps.mask = Boolean(properties.mask_url)
  caps.promptExpansion = properties.enable_prompt_expansion?.type === "boolean"
  if (properties.images) {
    const max = properties.images.maxItems
    caps.maxReferences = Number.isInteger(max) && max >= 1 ? max : null
  } else if (properties.image) {
    const max = properties.reference_images?.maxItems ?? 0
    caps.maxReferences = Number.isInteger(max) && max >= 0 ? max + 1 : null
  } else caps.maxReferences = 0
  caps.maskReferencesMax = null
  for (const entry of schema.allOf ?? []) {
    // The schema prohibits mask plus N guidance images. Count the source image too.
    const not = entry.not
    const min = not?.properties?.reference_images?.minItems
    if (Object.keys(entry).length !== 1 || !not ||
        Object.keys(not).sort().join(",") !== "properties,required" ||
        Object.keys(not.properties ?? {}).join(",") !== "reference_images" ||
        Object.keys(not.properties.reference_images).join(",") !== "minItems" ||
        !Array.isArray(not.required) || not.required.length !== 2 ||
        !not.required.includes("mask_url") || !not.required.includes("reference_images") ||
        !properties.image || !properties.mask_url || !properties.reference_images ||
        !Number.isInteger(min) || min < 1 || caps.maskReferencesMax !== null) {
      throw new Error(`Unsupported WaveSpeed combined constraint: ${row.model_id}`)
    }
    caps.maskReferencesMax = min
  }
  caps.source = { kind: "vendor-schema", url: "https://api.wavespeed.ai/api/v3/models" }
  return caps
}

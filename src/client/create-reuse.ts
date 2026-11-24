import type { Dispatch, SetStateAction } from 'react'
import type { ClientReference, CreateDraft } from './App.tsx'
import type { GalleryImage, ModelConfig, ParameterValue } from '../shared/types.ts'

/**
 * Pure rules for the create page: reference capacity, parameter filtering when a
 * draft is reused against another model, and reference bookkeeping. Kept free of
 * DOM/React state so `tests/client-create*.test.mjs` can drive it directly.
 */

export const GALLERY_REFERENCE_MODE_NONE = 'none'

/** Maximum reference count the model accepts; 0 means "no reference images". */
export function referenceCapacity(model: ModelConfig | undefined | null): number {
  if (!model || model.reference.mode === GALLERY_REFERENCE_MODE_NONE) return 0
  const declared = model.reference.maxImages
  if (typeof declared === 'number' && Number.isFinite(declared)) return Math.max(0, Math.trunc(declared))
  return model.reference.multiple ? 16 : 1
}

export function supportsReferences(model: ModelConfig | undefined | null): boolean {
  return referenceCapacity(model) > 0
}

export function resolveModel(models: readonly ModelConfig[], modelId: string | undefined, defaultModelId?: string): ModelConfig | undefined {
  return models.find(model => model.id === modelId)
    ?? models.find(model => model.id === defaultModelId)
    ?? models[0]
}

export function defaultsForModel(model: ModelConfig | undefined): Record<string, ParameterValue> {
  const entries = (model?.fields ?? [])
    .filter(field => field.defaultValue !== undefined)
    .map(field => [field.key, field.defaultValue!] as const)
  return Object.fromEntries(entries)
}

function numberValue(field: ModelConfig['fields'][number], value: ParameterValue): number | undefined {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(numeric)) return undefined
  if (field.type === 'integer' && !Number.isInteger(numeric)) return undefined
  if (field.min !== undefined && numeric < field.min) return undefined
  if (field.max !== undefined && numeric > field.max) return undefined
  return numeric
}

/** Coerce one stored value into what this field can actually send, else drop it. */
export function coerceParamValue(field: ModelConfig['fields'][number], value: ParameterValue | undefined): ParameterValue | undefined {
  if (value === undefined) return undefined
  switch (field.type) {
    case 'number':
    case 'integer':
      return numberValue(field, value)
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined
    case 'select': {
      const options = field.options ?? []
      if (options.length === 0) return typeof value === 'string' ? value : undefined
      const match = options.find(option => String(option.value) === String(value))
      return match ? match.value : undefined
    }
    case 'size':
    case 'text':
    case 'textarea':
    default:
      return typeof value === 'string' ? value : undefined
  }
}

export interface ParameterFilterResult {
  params: Record<string, ParameterValue>
  /** Keys that were dropped because the target model has no such field. */
  removedFields: string[]
  /** Keys that survived the model field whitelist but not the field's own type/range. */
  droppedValues: string[]
}

/**
 * Keep only parameters the target model declares, with values it can accept.
 * Reusing an image from another model used to forward foreign keys to the new
 * model's request body, which the Host then silently forwarded or rejected.
 */
export function filterParamsForModel(model: ModelConfig | undefined, params: Record<string, ParameterValue> = {}): ParameterFilterResult {
  const fields = new Map((model?.fields ?? []).map(field => [field.key, field]))
  const kept: Record<string, ParameterValue> = {}
  const removedFields: string[] = []
  const droppedValues: string[] = []
  for (const [key, value] of Object.entries(params)) {
    const field = fields.get(key)
    if (!field) { removedFields.push(key); continue }
    const coerced = coerceParamValue(field, value)
    if (coerced === undefined) { droppedValues.push(key); continue }
    kept[key] = coerced
  }
  return { params: kept, removedFields, droppedValues }
}

export function missingRequiredFields(model: ModelConfig | undefined, params: Record<string, ParameterValue>): string[] {
  return (model?.fields ?? [])
    .filter(field => field.required)
    .filter(field => {
      const value = params[field.key] ?? field.defaultValue
      return value === undefined || value === ''
    })
    .map(field => field.label)
}

function sameReference(left: ClientReference, right: ClientReference): boolean {
  const a = left.input
  const b = right.input
  if (a.type === 'gallery' && b.type === 'gallery') return a.id === b.id
  if (a.type === 'upload' && b.type === 'upload') return a.name === b.name && a.data === b.data
  return false
}

/** De-duplicate and trim a reference list to the model's capacity. */
export function sanitizeReferences(model: ModelConfig | undefined, references: readonly ClientReference[]): ClientReference[] {
  const capacity = referenceCapacity(model)
  if (capacity === 0) return []
  const unique: ClientReference[] = []
  for (const reference of references) {
    if (unique.some(item => sameReference(item, reference))) continue
    unique.push(reference)
  }
  return unique.slice(0, capacity)
}

export interface AddReferenceResult {
  references: ClientReference[]
  error?: string
}

/**
 * Add one reference while respecting capacity. The previous implementation
 * appended from a captured `draft.references`, so two async uploads could both
 * pass the capacity check and overflow the model's limit.
 */
export function addReference(model: ModelConfig | undefined, references: readonly ClientReference[], reference: ClientReference): AddReferenceResult {
  const capacity = referenceCapacity(model)
  if (capacity === 0) return { references: [...references], error: '当前模型不支持参考图' }
  if (references.some(item => sameReference(item, reference))) return { references: [...references] }
  if (references.length >= capacity) return { references: [...references], error: `参考图最多 ${capacity} 张` }
  return { references: [...references, reference] }
}

export function referenceLimitText(capacity: number): string {
  if (capacity <= 0) return '此模型不支持参考图'
  return capacity > 1 ? `参考图最多 ${capacity} 张` : '此模型只接受一张参考图'
}

export function referenceLimitMessage(model: ModelConfig | undefined): string {
  return referenceLimitText(referenceCapacity(model))
}

export interface ReusePlanInput {
  models: readonly ModelConfig[]
  image: GalleryImage
  asReference: boolean
  currentModelId?: string
  currentParams: Record<string, ParameterValue>
  currentReferences: readonly ClientReference[]
  defaultModelId?: string
}

export interface ReusePlan {
  ok: boolean
  error?: string
  /** Informational note for the toast, e.g. a model fallback. */
  note?: string
  modelId?: string
  prompt: string
  params: Record<string, ParameterValue>
  references: ClientReference[]
  reference?: ClientReference
  /** True when the plan reset parameters instead of restoring the stored ones. */
  paramsReset: boolean
}

function galleryReferenceOf(image: GalleryImage): ClientReference {
  return { input: { type: 'gallery', id: image.id }, name: image.fileName, url: image.url }
}

/**
 * Decide what "再次创作" / "用作参考" do, before any React state is written.
 *
 * - 再次创作: switch to the image's model when it is still enabled, restore the
 *   prompt and the parameters that model understands, keep the user's existing
 *   references trimmed to the target capacity.
 * - 用作参考: keep the current draft model (the image's model may be disabled or
 *   may not accept references at all), reset foreign parameters when the draft
 *   model is not the current one, and add the image as one gallery reference.
 */
export function planReuse(input: ReusePlanInput): ReusePlan {
  const { image, asReference, currentParams = {} } = input
  if (asReference) {
    const target = resolveModel(input.models, input.currentModelId, input.defaultModelId)
    if (!target) return { ok: false, error: '没有可用的生图模型，请先在设置里启用模型', prompt: image.prompt, params: {}, references: [], paramsReset: true }
    if (!supportsReferences(target)) {
      return { ok: false, error: `${target.name} 不支持参考图，请切换到支持图生图的模型`, prompt: image.prompt, params: {}, references: [], paramsReset: true }
    }
    const capacity = referenceCapacity(target)
    if (input.currentReferences.length >= capacity) {
      return { ok: false, error: referenceLimitMessage(target), prompt: image.prompt, params: {}, references: [...input.currentReferences], paramsReset: false }
    }
    const modelChanged = target.id !== input.currentModelId
    const params = modelChanged ? defaultsForModel(target) : filterParamsForModel(target, currentParams).params
    const added = addReference(target, input.currentReferences, galleryReferenceOf(image))
    return {
      ok: added.error === undefined,
      error: added.error,
      modelId: target.id,
      prompt: image.prompt,
      params,
      references: added.references,
      reference: galleryReferenceOf(image),
      paramsReset: modelChanged,
    }
  }
  const stored = input.models.find(model => model.id === image.modelId)
  const target = stored ?? resolveModel(input.models, undefined, input.defaultModelId)
  if (!target) return { ok: false, error: '没有可用的生图模型，请先在设置里启用模型', prompt: image.prompt, params: {}, references: [], paramsReset: true }
  const restored = filterParamsForModel(target, image.params ?? {})
  const params = { ...defaultsForModel(target), ...restored.params }
  return {
    ok: true,
    note: stored ? undefined : `原模型已不可用，已回退到 ${target.name}`,
    modelId: target.id,
    prompt: image.prompt,
    params,
    references: sanitizeReferences(target, input.currentReferences),
    paramsReset: true,
  }
}

/** Pre-generation guard: the Host would reject these anyway, but silently. */
export function validateReferenceDraft(model: ModelConfig | undefined, references: readonly { input: { type: string } }[]): string {
  const capacity = referenceCapacity(model)
  if (references.length === 0) return ''
  if (capacity === 0) return `${model?.name ?? '当前模型'} 不支持参考图，请先移除参考图片`
  if (references.length > capacity) return referenceLimitMessage(model)
  return ''
}

/** Selector helper: ids already used as references, so the picker can mark them. */
export function referencedGalleryIds(references: readonly ClientReference[]): Set<string> {
  const ids = new Set<string>()
  for (const reference of references) {
    if (reference.input.type === 'gallery') ids.add(reference.input.id)
  }
  return ids
}

/**
 * Stable React key for a reference chip. Using the array index made the chip's
 * role input jump to a neighbour after a removal (index 1 becomes index 0 and
 * React reuses the wrong DOM node).
 */
export function referenceKey(reference: ClientReference): string {
  const input = reference.input
  if (input.type === 'gallery') return `gallery:${input.id}`
  if (input.type === 'upload') return `upload:${input.name}:${input.data.length}:${input.data.slice(0, 24)}`
  if (input.type === 'latest') return `latest:${input.role ?? ''}`
  if (input.type === 'message') return `message:${input.messageId}:${input.attachmentId ?? ''}`
  return `reference:${reference.name}`
}

/**
 * Shared setter used by the upload path: apply the capacity check against the
 * *latest* draft instead of a value captured before an async FileReader finished.
 */
export function appendReferenceDraft(
  setDraft: Dispatch<SetStateAction<CreateDraft>>,
  model: ModelConfig | undefined,
  reference: ClientReference,
  onError?: (message: string) => void,
): void {
  setDraft(current => {
    const added = addReference(model, current.references, reference)
    if (added.error && onError) onError(added.error)
    return added.error && added.references.length === current.references.length && !added.references.includes(reference)
      ? current
      : { ...current, references: added.references }
  })
}

import type {
  AutonomyPolicy,
  ParameterField,
  ParameterOption,
  ParameterType,
  ParameterValue,
  PublicStudioSettings,
} from '../../shared/types.ts'

/**
 * Pure helpers for the settings forms.
 *
 * Each parameter row keeps its own stable internal id and its own option text. The rows used
 * to be keyed by the array index, so removing or reordering a parameter made React reuse the
 * wrong row and the "选项" textarea content jumped to a different parameter.
 */

export interface FieldDraft {
  /** Stable internal id: never derived from the array position. */
  uid: string
  field: ParameterField
  /** Raw number/integer input: never coerced while typing (including partial `1.`). */
  defaultText?: string
  defaultTextError?: string
  /** Raw textarea content; kept per row so it can never be read for the wrong parameter. */
  optionsText: string
}

let uidCounter = 0

export function createUid(prefix = 'draft'): string {
  uidCounter += 1
  const random = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 10)
    : Math.random().toString(36).slice(2, 12)
  return `${prefix}-${random}-${uidCounter.toString(36)}`
}

export function optionsToText(options: readonly ParameterOption[] | undefined | null): string {
  return (options ?? []).map(option => `${String(option.value)}=${option.label}`).join('\n')
}

/**
 * Parse the one-option-per-line textarea. A number-typed value that does not parse keeps the
 * raw text instead of becoming `NaN`, which the old implementation happily sent to the Host.
 */
export function parseOptionsText(text: string, type: ParameterType): ParameterOption[] {
  const options: ParameterOption[] = []
  for (const source of text.split('\n')) {
    const line = source.trim()
    if (!line) continue
    const at = line.indexOf('=')
    const rawValue = (at >= 0 ? line.slice(0, at) : line).trim()
    if (!rawValue) continue
    const label = (at >= 0 ? line.slice(at + 1) : line).trim() || rawValue
    if (type === 'number' || type === 'integer') {
      const numeric = Number(rawValue)
      options.push({ value: Number.isFinite(numeric) ? numeric : rawValue, label })
    } else if (type === 'boolean') {
      options.push({ value: rawValue === 'true', label })
    } else {
      options.push({ value: rawValue, label })
    }
  }
  return options
}

export function toFieldDrafts(
  fields: readonly ParameterField[] | undefined | null,
  nextUid: () => string = () => createUid('field'),
): FieldDraft[] {
  return (fields ?? []).map(field => ({ uid: nextUid(), field: structuredClone(field), defaultText: field.type === 'number' || field.type === 'integer' ? String(field.defaultValue ?? '') : undefined, optionsText: optionsToText(field.options) }))
}

export function fromFieldDrafts(drafts: readonly FieldDraft[]): ParameterField[] {
  const fields: ParameterField[] = []
  const errors: Array<{ uid: string; key: string; message: string }> = []
  for (const draft of drafts) {
    const field = structuredClone(draft.field)
    if ((field.type === 'number' || field.type === 'integer') && draft.defaultText !== undefined) {
      if (draft.defaultText === '') delete field.defaultValue
      else {
        const parsed = parseNumberDefault(draft.defaultText, field.type)
        if (!parsed.ok) errors.push({ uid: draft.uid, key: field.key, message: parsed.message })
        else field.defaultValue = parsed.value
      }
    }
    fields.push(field)
  }
  if (errors.length > 0) throw new FieldDraftParseError(errors)
  return fields
}

/** Parse only at blur/save: unlike `Number`, this accepts `1.` but not blank or NaN. */
export function parseNumberDefault(raw: string, type: 'number' | 'integer'): { ok: true; value: number } | { ok: false; message: string } {
  const text = raw.trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return { ok: false, message: '请输入有效数字，例如 1.5、-1 或 1.' }
  const value = Number(text)
  if (!Number.isFinite(value)) return { ok: false, message: '数字超出可用范围，请输入有限数字' }
  if (type === 'integer' && !Number.isSafeInteger(value)) return { ok: false, message: '整数必须是安全整数（-9007199254740991 到 9007199254740991）' }
  return { ok: true, value }
}

export class FieldDraftParseError extends Error {
  readonly errors: Array<{ uid: string; key: string; message: string }>
  constructor(errors: Array<{ uid: string; key: string; message: string }>) {
    super(errors.map(error => `${error.key || '未命名参数'}：${error.message}`).join('；'))
    this.name = 'FieldDraftParseError'
    this.errors = errors
  }
}

export interface NumberConstraintIssue {
  uid?: string
  key: string
  label?: string
  attribute: 'defaultValue' | 'step' | 'min' | 'max' | 'value'
  message: string
}

/** Keep invalid numeric metadata out of generation requests and native range/step inputs. */
export function validateNumberConstraints(fields: readonly ParameterField[], drafts?: readonly FieldDraft[]): NumberConstraintIssue[] {
  const issues: NumberConstraintIssue[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    if (field.type !== 'number' && field.type !== 'integer') continue
    const uid = drafts?.[index]?.uid
    const add = (attribute: NumberConstraintIssue['attribute'], message: string) => issues.push({ uid, key: field.key, label: field.label, attribute, message })
    const numeric = (attribute: 'defaultValue' | 'step' | 'min' | 'max') => {
      const raw = field[attribute]
      if (raw === undefined) return null
      if (typeof raw !== 'number' || !Number.isFinite(raw) || (field.type === 'integer' && !Number.isSafeInteger(raw))) { add(attribute, `${attribute === 'defaultValue' ? '默认值' : attribute === 'step' ? '步长' : attribute === 'min' ? '最小值' : '最大值'}必须是${field.type === 'integer' ? '安全整数' : '有限数字'}`); return null }
      return raw
    }
    const min = numeric('min')
    const max = numeric('max')
    const step = numeric('step')
    const defaultValue = numeric('defaultValue')
    if (step !== null && step <= 0) add('step', '步长必须是大于 0 的有限数字')
    if (min !== null && max !== null && min > max) add('max', '最大值不能小于最小值')
    for (const [attribute, value] of [['defaultValue', defaultValue], ['min', min], ['max', max]] as const) {
      if (value === null) continue
      if (min !== null && value < min) add(attribute, '数值不能小于最小值')
      if (max !== null && value > max) add(attribute, '数值不能大于最大值')
    }
    if (step !== null && step > 0 && defaultValue !== null) {
      const steps = (defaultValue - (min ?? 0)) / step
      if (Math.abs(steps - Math.round(steps)) >= 1e-8) add('defaultValue', '默认值必须是步长的整数倍')
    }
    if (step !== null && step > 0 && min !== null && max !== null) {
      const offset = (max - min) / step
      if (!Number.isSafeInteger(offset)) add('step', '最小值到最大值之间的步数必须是安全整数')
    }
  }
  return issues
}

/** Smallest unused `paramN` key, so a deletion leaves no numbering hole and cannot duplicate. */
export function nextParameterKey(drafts: readonly FieldDraft[]): string {
  const taken = new Set(drafts.map(draft => draft.field.key))
  for (let index = 1; ; index += 1) {
    const candidate = `param${index}`
    if (!taken.has(candidate)) return candidate
  }
}

export function addFieldDraft(drafts: readonly FieldDraft[], nextUid: () => string = () => createUid('field')): FieldDraft[] {
  const key = nextParameterKey(drafts)
  const label = key.replace(/^param(\d+)$/, '参数 $1')
  return [...drafts, { uid: nextUid(), optionsText: '', field: { key, apiName: '', label, type: 'text' } }]
}

export function updateFieldDraft(drafts: readonly FieldDraft[], uid: string, changes: Partial<ParameterField>): FieldDraft[] {
  return drafts.map(draft => {
    if (draft.uid !== uid) return draft
    const nextType = changes.type ?? draft.field.type
    const typeChanged = nextType !== draft.field.type
    const field: ParameterField = { ...draft.field, ...changes }
    let optionsText = draft.optionsText
    // Options only exist for `select`; keep the textarea and the payload in lockstep so a
    // type switch cannot leave stale option values on an unrelated control type.
    if (typeChanged && nextType !== 'select') {
      field.options = undefined
      optionsText = ''
    }
    if (typeChanged && nextType === 'select') field.options = parseOptionsText(optionsText, nextType)
    const defaultText = field.type === 'number' || field.type === 'integer' ? String(field.defaultValue ?? '') : undefined
    return { uid: draft.uid, field, optionsText, defaultText }
  })
}

export function updateFieldDefaultText(drafts: readonly FieldDraft[], uid: string, text: string): FieldDraft[] {
  return drafts.map(draft => draft.uid === uid ? { ...draft, defaultText: text } : draft)
}

export function setFieldDefaultValue(drafts: readonly FieldDraft[], uid: string, value: ParameterValue | undefined): FieldDraft[] {
  return drafts.map(draft => {
    if (draft.uid !== uid) return draft
    const field = { ...draft.field, defaultValue: value }
    return { ...draft, field, defaultText: field.type === 'number' || field.type === 'integer' ? String(value ?? '') : undefined }
  })
}

export function setFieldOptionsText(drafts: readonly FieldDraft[], uid: string, text: string): FieldDraft[] {
  return drafts.map(draft => {
    if (draft.uid !== uid) return draft
    const field: ParameterField = draft.field.type === 'select'
      ? { ...draft.field, options: parseOptionsText(text, draft.field.type) }
      : draft.field
    return { uid: draft.uid, field, optionsText: text }
  })
}

export function removeFieldDraft(drafts: readonly FieldDraft[], uid: string): FieldDraft[] {
  return drafts.filter(draft => draft.uid !== uid)
}

export function duplicateFieldKeys(drafts: readonly FieldDraft[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const draft of drafts) {
    const key = draft.field.key.trim()
    if (!key) continue
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return [...duplicates]
}

export interface PreferencesDraft {
  defaultModelId: string
  imageDirectory: string
  autonomy: AutonomyPolicy
}

export type PreferencesSnapshot = PreferencesDraft

type PreferencesSource = Pick<PublicStudioSettings, 'defaultModelId' | 'imageDirectory' | 'autonomy'>

export function preferencesFromSettings(settings: PreferencesSource): PreferencesSnapshot {
  return {
    defaultModelId: settings.defaultModelId ?? '',
    imageDirectory: settings.imageDirectory,
    autonomy: settings.autonomy,
  }
}

/** Identity of the persisted preferences, used to notice changes made outside this form. */
export function preferencesSignature(settings: PreferencesSource): string {
  return JSON.stringify(preferencesFromSettings(settings))
}

export interface PreferencesPatchOptions {
  /** Only meaningful together with a directory change. */
  moveImages?: boolean
}

/**
 * Build a minimal `PUT /settings` body: only fields the user actually changed are sent.
 *
 * This matters beyond bandwidth. Saving the whole form used to resend an old
 * `defaultModelId` along with unrelated text, and "设为默认" refreshed page state and could
 * overwrite preferences the user had not saved yet. With a diff an untouched field is never
 * written back, so the Host keeps owning it.
 */
export function preferencesPatch(
  saved: PreferencesSnapshot,
  draft: PreferencesDraft,
  options: PreferencesPatchOptions = {},
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (draft.defaultModelId !== saved.defaultModelId) patch.defaultModelId = draft.defaultModelId || null
  const directory = draft.imageDirectory.trim()
  if (directory !== saved.imageDirectory) {
    patch.imageDirectory = directory
    if (options.moveImages !== undefined) patch.moveImages = options.moveImages
  }
  if (draft.autonomy !== saved.autonomy) patch.autonomy = draft.autonomy
  return patch
}

export function preferencesDirty(saved: PreferencesSnapshot, draft: PreferencesDraft): boolean {
  return Object.keys(preferencesPatch(saved, draft)).length > 0
}

export interface DefaultModelChoice {
  id: string
  label: string
  providerId: string
  providerName: string
  modelName: string
  /** Present when the Host would reject this model as the default. */
  blockedReason?: string
}

export interface DefaultModelCatalog {
  eligible: DefaultModelChoice[]
  ineligible: DefaultModelChoice[]
}

/**
 * The Host only accepts a default model that belongs to an enabled provider and is enabled
 * itself. Mirror that rule so the dropdown never offers a choice the save would reject.
 */
export function defaultModelCatalog(settings: Pick<PublicStudioSettings, 'providers' | 'models'>): DefaultModelCatalog {
  const providers = new Map(settings.providers.map(provider => [provider.id, provider]))
  const eligible: DefaultModelChoice[] = []
  const ineligible: DefaultModelChoice[] = []
  for (const model of settings.models) {
    const provider = providers.get(model.providerId)
    const providerName = provider?.name ?? '未知供应商'
    const choice: DefaultModelChoice = {
      id: model.id,
      label: `${providerName} / ${model.name}`,
      providerId: model.providerId,
      providerName,
      modelName: model.name,
    }
    const blockedReason = !provider
      ? '供应商已不存在'
      : !provider.enabled
        ? `供应商“${providerName}”已停用`
        : !model.enabled
          ? '模型已停用'
          : undefined
    if (blockedReason) ineligible.push({ ...choice, blockedReason })
    else eligible.push(choice)
  }
  return { eligible, ineligible }
}

/** Whether the Host would accept this model id as the default. */
export function defaultModelEligible(
  settings: Pick<PublicStudioSettings, 'providers' | 'models'>,
  modelId: string | undefined | null,
): boolean {
  if (!modelId) return false
  return defaultModelCatalog(settings).eligible.some(choice => choice.id === modelId)
}

/** Why the currently stored default cannot be kept, if it cannot. */
export function blockedDefaultReason(
  settings: Pick<PublicStudioSettings, 'providers' | 'models'>,
  modelId: string | undefined | null,
): string | undefined {
  if (!modelId) return undefined
  return defaultModelCatalog(settings).ineligible.find(choice => choice.id === modelId)?.blockedReason
}

/** Deleting a provider cascades on the Host: its models are removed with it. */
export function providerDeleteMessage(providerName: string, modelCount: number): string {
  return modelCount > 0
    ? `删除供应商“${providerName}”？其下 ${modelCount} 个模型会一并级联删除，已生成图片不受影响。`
    : `删除供应商“${providerName}”？已生成图片不受影响。`
}

/**
 * Whether navigating from one editor node to another needs a confirmation.
 *
 * Re-selecting the same node is not a navigation (the editor keeps its draft either way), so
 * it must never nag or remount. Any other target from a dirty editor must ask first, because
 * switching unmounts the form and throws away provider/model drafts and JSON templates.
 */
export function shouldConfirmSwitch(currentKey: string, nextKey: string, dirty: boolean): boolean {
  if (!dirty) return false
  return currentKey !== nextKey
}
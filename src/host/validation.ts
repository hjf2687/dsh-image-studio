import { StudioError, invariant } from './errors.ts'
import { dataPathSegments, setDataPath } from './paths.ts'
import type {
  AutonomyPolicy,
  ModelConfig,
  ParameterField,
  ParameterOption,
  ParameterValue,
  ProviderConfig,
  ReferenceConfig,
  ResponseConfig,
} from '../shared/types.ts'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function objectInput(value: unknown, label = 'Request body'): Record<string, unknown> {
  invariant(isRecord(value), 'INVALID_INPUT', `${label} must be a JSON object.`)
  return value
}

function requiredString(value: unknown, label: string, maxLength = 512): string {
  invariant(typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength,
    'INVALID_INPUT', `${label} must be a non-empty string of at most ${maxLength} characters.`)
  return value.trim()
}

function optionalString(value: unknown, label: string, maxLength = 8192): string | undefined {
  if (value === undefined) return undefined
  invariant(typeof value === 'string' && value.length <= maxLength && !/[\r\n\u0000]/.test(value),
    'INVALID_INPUT', `${label} is invalid.`)
  return value
}

function id(value: unknown, label: string): string {
  const result = requiredString(value, label, 128)
  invariant(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result), 'INVALID_INPUT', `${label} contains unsupported characters.`)
  return result
}

function boolean(value: unknown, label: string): boolean {
  invariant(typeof value === 'boolean', 'INVALID_INPUT', `${label} must be boolean.`)
  return value
}

function timeout(value: unknown): number | undefined {
  if (value === undefined) return undefined
  invariant(typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 600_000,
    'INVALID_INPUT', 'timeoutMs must be between 1 and 600000 milliseconds.')
  return Math.floor(value)
}

function httpUrl(value: unknown): string {
  const text = requiredString(value, 'baseUrl', 4096)
  let url: URL
  try { url = new URL(text) } catch { throw new StudioError('INVALID_INPUT', 'baseUrl must be a valid absolute HTTP(S) URL.') }
  invariant((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.hash,
    'INVALID_INPUT', 'baseUrl must be an HTTP(S) URL without embedded credentials or a fragment.')
  return text.replace(/\/+$/, '')
}

function headerName(value: unknown, label: string): string {
  const name = requiredString(value, label, 128)
  invariant(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !/^(?:host|content-length|connection)$/i.test(name),
    'INVALID_INPUT', `${label} is not an allowed HTTP header name.`)
  return name
}

export function normalizeProvider(input: unknown, existing?: ProviderConfig): ProviderConfig {
  const value = objectInput(input, 'Provider')
  const providerId = existing?.id ?? id(value.id, 'Provider id')
  if (value.id !== undefined) invariant(value.id === providerId, 'INVALID_INPUT', 'Provider id cannot be changed.')
  const authIn = value.authIn ?? existing?.authIn ?? 'header'
  invariant(authIn === 'header' || authIn === 'query', 'INVALID_INPUT', 'authIn must be header or query.')
  const headersInput = value.headers === undefined ? existing?.headers : value.headers
  let headers: Record<string, string> | undefined
  if (headersInput !== undefined) {
    const record = objectInput(headersInput, 'Provider headers')
    headers = {}
    for (const [key, headerValue] of Object.entries(record)) {
      const name = headerName(key, 'Custom header name')
      headers[name] = optionalString(headerValue, `Header ${name}`, 8192) ?? ''
    }
  }
  const apiKey = value.apiKey === undefined ? existing?.apiKey : optionalString(value.apiKey, 'apiKey', 8192)
  const provider: ProviderConfig = {
    id: providerId,
    name: requiredString(value.name ?? existing?.name, 'Provider name', 256),
    protocol: (value.protocol ?? existing?.protocol) as ProviderConfig['protocol'],
    baseUrl: httpUrl(value.baseUrl ?? existing?.baseUrl),
    enabled: value.enabled === undefined ? existing?.enabled ?? true : boolean(value.enabled, 'Provider enabled'),
    authIn,
    ...apiKey ? { apiKey } : {},
    ...headers && Object.keys(headers).length ? { headers } : {},
  }
  invariant(provider.protocol === 'openai-images' || provider.protocol === 'http-template',
    'INVALID_INPUT', 'Provider protocol must be openai-images or http-template.')
  const authHeader = value.authHeader === undefined ? existing?.authHeader : value.authHeader
  const authScheme = value.authScheme === undefined ? existing?.authScheme : value.authScheme
  const authQueryName = value.authQueryName === undefined ? existing?.authQueryName : value.authQueryName
  if (provider.authIn === 'header') {
    provider.authHeader = authHeader === undefined ? 'Authorization' : headerName(authHeader, 'authHeader')
    provider.authScheme = authScheme === undefined ? 'Bearer' : optionalString(authScheme, 'authScheme', 128) ?? ''
    delete provider.authQueryName
  } else {
    provider.authQueryName = requiredString(authQueryName ?? 'key', 'authQueryName', 128)
    invariant(/^[A-Za-z0-9_.-]+$/.test(provider.authQueryName), 'INVALID_INPUT', 'authQueryName contains unsupported characters.')
    delete provider.authHeader
    delete provider.authScheme
  }
  const timeoutMs = timeout(value.timeoutMs === undefined ? existing?.timeoutMs : value.timeoutMs)
  if (timeoutMs !== undefined) provider.timeoutMs = timeoutMs
  const allowPrivate = value.allowPrivateImageDownloads === undefined
    ? existing?.allowPrivateImageDownloads
    : boolean(value.allowPrivateImageDownloads, 'allowPrivateImageDownloads')
  if (allowPrivate !== undefined) provider.allowPrivateImageDownloads = allowPrivate
  return provider
}

function parameterOption(input: unknown): ParameterOption {
  const value = objectInput(input, 'Parameter option')
  const optionValue = value.value
  invariant(['string', 'number', 'boolean'].includes(typeof optionValue)
    && (typeof optionValue !== 'number' || Number.isFinite(optionValue)), 'INVALID_INPUT', 'Invalid parameter option value.')
  return { label: requiredString(value.label, 'Option label', 256), value: optionValue as ParameterValue }
}

function parameterField(input: unknown): ParameterField {
  const value = objectInput(input, 'Parameter field')
  const type = value.type
  invariant(['text', 'textarea', 'number', 'integer', 'boolean', 'select', 'size'].includes(String(type)),
    'INVALID_INPUT', 'Unsupported parameter field type.')
  const key = id(value.key, 'Parameter key')
  const apiName = requiredString(value.apiName ?? key, `apiName for ${key}`, 512)
  dataPathSegments(apiName)
  const field: ParameterField = {
    key,
    apiName,
    label: requiredString(value.label ?? key, `Label for ${key}`, 256),
    type: type as ParameterField['type'],
  }
  for (const name of ['required', 'advanced'] as const) {
    if (value[name] !== undefined) field[name] = boolean(value[name], name)
  }
  for (const name of ['description', 'placeholder'] as const) {
    const text = optionalString(value[name], name, 4096)
    if (text !== undefined) field[name] = text
  }
  if (value.options !== undefined) {
    invariant(Array.isArray(value.options), 'INVALID_INPUT', `Options for ${key} must be an array.`)
    field.options = value.options.map(parameterOption)
  }
  if (field.type === 'select') invariant(field.options && field.options.length > 0, 'INVALID_INPUT', `Select field ${key} needs options.`)
  for (const name of ['min', 'max', 'step'] as const) {
    if (value[name] !== undefined) {
      invariant(typeof value[name] === 'number' && Number.isFinite(value[name]), 'INVALID_INPUT', `${name} for ${key} must be finite.`)
      field[name] = value[name] as number
    }
  }
  if (field.step !== undefined) invariant(field.step > 0, 'INVALID_INPUT', `Step for ${key} must be positive.`)
  if (field.min !== undefined && field.max !== undefined) invariant(field.min <= field.max, 'INVALID_INPUT', `Range for ${key} is invalid.`)
  if (value.defaultValue !== undefined) field.defaultValue = validateParameterValue(field, value.defaultValue)
  return field
}

function validateParameterValue(field: ParameterField, input: unknown): ParameterValue {
  const value = input
  switch (field.type) {
    case 'number':
    case 'integer':
      invariant(typeof value === 'number' && Number.isFinite(value), 'INVALID_PARAMS', `${field.key} must be a finite number.`)
      if (field.type === 'integer') invariant(Number.isSafeInteger(value), 'INVALID_PARAMS', `${field.key} must be a safe integer.`)
      if (field.min !== undefined) invariant(value >= field.min, 'INVALID_PARAMS', `${field.key} is below its minimum.`)
      if (field.max !== undefined) invariant(value <= field.max, 'INVALID_PARAMS', `${field.key} exceeds its maximum.`)
      if (field.step !== undefined) {
        const steps = (value - (field.min ?? 0)) / field.step
        invariant(Math.abs(steps - Math.round(steps)) < 1e-8, 'INVALID_PARAMS', `${field.key} does not match its step.`)
      }
      break
    case 'boolean':
      invariant(typeof value === 'boolean', 'INVALID_PARAMS', `${field.key} must be boolean.`)
      break
    default:
      invariant(typeof value === 'string' && value.length <= 32_768, 'INVALID_PARAMS', `${field.key} must be a string.`)
      if (field.type === 'size') invariant(value.trim().length > 0 && value.length <= 128, 'INVALID_PARAMS', `${field.key} must be a non-empty size.`)
      break
  }
  if (field.options) invariant(field.options.some(option => option.value === value), 'INVALID_PARAMS', `${field.key} is not an allowed option.`)
  return value as ParameterValue
}

export function validateParams(model: ModelConfig, input: unknown): Record<string, ParameterValue> {
  const supplied = input === undefined ? {} : objectInput(input, 'params')
  const fields = new Map(model.fields.map(field => [field.key, field]))
  for (const key of Object.keys(supplied)) invariant(fields.has(key), 'INVALID_PARAMS', `Unknown model parameter: ${key}.`)
  const result: Record<string, ParameterValue> = {}
  for (const field of model.fields) {
    const value = supplied[field.key] === undefined ? field.defaultValue : supplied[field.key]
    if (value === undefined || value === null || value === '') {
      invariant(!field.required, 'INVALID_PARAMS', `Missing required model parameter: ${field.key}.`)
      continue
    }
    result[field.key] = validateParameterValue(field, value)
  }
  return result
}

function referenceConfig(input: unknown): ReferenceConfig {
  const value = input === undefined ? {} : objectInput(input, 'reference')
  const mode = value.mode ?? 'none'
  invariant(['none', 'data-url', 'base64', 'image-url-objects', 'multipart'].includes(String(mode)),
    'INVALID_INPUT', 'Unsupported reference mode.')
  const reference: ReferenceConfig = { mode: mode as ReferenceConfig['mode'] }
  if (value.multiple !== undefined) reference.multiple = boolean(value.multiple, 'reference.multiple')
  if (value.maxImages !== undefined) {
    invariant(Number.isSafeInteger(value.maxImages) && (value.maxImages as number) >= 1 && (value.maxImages as number) <= 20,
      'INVALID_INPUT', 'reference.maxImages must be an integer between 1 and 20.')
    reference.maxImages = value.maxImages as number
  }
  for (const name of ['field', 'editEndpoint'] as const) {
    const text = optionalString(value[name], name, 4096)
    if (text) reference[name] = text
  }
  if (reference.field) dataPathSegments(reference.field)
  return reference
}

function responseConfig(input: unknown): ResponseConfig | undefined {
  if (input === undefined) return undefined
  const value = objectInput(input, 'response')
  const response: ResponseConfig = {}
  if (value.type !== undefined) {
    invariant(['json', 'binary', 'markdown'].includes(String(value.type)), 'INVALID_INPUT', 'response.type must be json, binary, or markdown.')
    response.type = value.type as ResponseConfig['type']
  }
  for (const name of ['imagesPath', 'urlPath', 'base64Path'] as const) {
    const path = optionalString(value[name], name, 1024)
    if (path) {
      dataPathSegments(path)
      response[name] = path
    }
  }
  return response
}

/**
 * `null` and `{}` mean "clear this optional block", so a model can be switched back to
 * standard field mapping. The Web editor sends `null` whenever its template or polling
 * textarea is emptied; treating that as a value used to store `bodyTemplate: null`, which
 * then made every generation fail with "Rendered HTTP body must be an object", and kept
 * stale polling config alive because `?? existing` swallowed the null.
 */
function clearsOptionalBlock(input: unknown): boolean {
  return input === null || (isRecord(input) && Object.keys(input).length === 0)
}

function jsonValue(input: unknown): unknown {
  if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
  if (typeof input === 'number') {
    invariant(Number.isFinite(input), 'INVALID_INPUT', 'Template numbers must be finite.')
    return input
  }
  if (Array.isArray(input)) return input.map(jsonValue)
  if (isRecord(input)) return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, jsonValue(value)]))
  throw new StudioError('INVALID_INPUT', 'bodyTemplate must contain only lossless JSON values.')
}

export function normalizeModel(input: unknown, providers: ProviderConfig[], existing?: ModelConfig, options: { validatePollingOrigin?: boolean } = {}): ModelConfig {
  const value = objectInput(input, 'Model')
  const modelId = existing?.id ?? id(value.id, 'Model id')
  if (value.id !== undefined) invariant(value.id === modelId, 'INVALID_INPUT', 'Model id cannot be changed.')
  const providerId = id(value.providerId ?? existing?.providerId, 'Model providerId')
  const provider = providers.find(item => item.id === providerId)
  invariant(provider, 'PROVIDER_NOT_FOUND', 'The selected provider does not exist.', 404)
  const fieldsInput = value.fields ?? existing?.fields ?? []
  invariant(Array.isArray(fieldsInput), 'INVALID_INPUT', 'Model fields must be an array.')
  const fields = fieldsInput.map(parameterField)
  invariant(new Set(fields.map(field => field.key)).size === fields.length, 'INVALID_INPUT', 'Model parameter keys must be unique.')
  const method = value.method ?? existing?.method ?? 'POST'
  invariant(method === 'POST' || method === 'PUT' || method === 'GET', 'INVALID_INPUT', 'Model method must be POST, PUT, or GET.')
  const model: ModelConfig = {
    id: modelId,
    providerId,
    name: requiredString(value.name ?? existing?.name, 'Model name', 256),
    remoteName: requiredString(value.remoteName ?? existing?.remoteName, 'Model remoteName', 512),
    enabled: value.enabled === undefined ? existing?.enabled ?? true : boolean(value.enabled, 'Model enabled'),
    method,
    fields,
    reference: referenceConfig(value.reference ?? existing?.reference),
  }
  const description = optionalString(value.description ?? existing?.description, 'Model description', 4096)
  if (description) model.description = description
  const endpoint = optionalString(value.endpoint ?? existing?.endpoint, 'Model endpoint', 4096)
  model.endpoint = endpoint || (provider.protocol === 'openai-images' ? '/images/generations' : '')
  const promptField = optionalString(value.promptField ?? existing?.promptField, 'promptField', 512) ?? 'prompt'
  const modelField = optionalString(value.modelField ?? existing?.modelField, 'modelField', 512) ?? 'model'
  dataPathSegments(promptField)
  dataPathSegments(modelField)
  model.promptField = promptField
  model.modelField = modelField
  const template = Object.hasOwn(value, 'bodyTemplate') ? value.bodyTemplate : existing?.bodyTemplate
  if (template !== undefined && !clearsOptionalBlock(template)) model.bodyTemplate = jsonValue(template)
  const responseInput = Object.hasOwn(value, 'response') ? value.response : existing?.response
  if (responseInput !== undefined && !clearsOptionalBlock(responseInput)) {
    const response = responseConfig(responseInput)
    if (response) model.response = response
  }
  const pollingInput = Object.hasOwn(value, 'polling') ? value.polling : existing?.polling
  if (pollingInput !== undefined && !clearsOptionalBlock(pollingInput)) {
    const polling = objectInput(pollingInput, 'polling')
    const successValues = polling.successValues
    const failureValues = polling.failureValues
    invariant(Array.isArray(successValues) && successValues.length > 0 && successValues.every(item => typeof item === 'string'),
      'INVALID_INPUT', 'polling.successValues must be a non-empty string array.')
    invariant(Array.isArray(failureValues) && failureValues.length > 0 && failureValues.every(item => typeof item === 'string'),
      'INVALID_INPUT', 'polling.failureValues must be a non-empty string array.')
    const pollUrl = requiredString(polling.pollUrl, 'polling.pollUrl', 4096)
    if (options.validatePollingOrigin !== false && /^https?:\/\//i.test(pollUrl)) {
      let target: URL
      try { target = new URL(pollUrl) } catch { throw new StudioError('INVALID_INPUT', 'polling.pollUrl is not a valid URL.') }
      invariant(target.origin === new URL(provider.baseUrl).origin, 'INVALID_INPUT',
        'polling.pollUrl must stay on the configured provider origin.', 400)
    }
    const jobIdPath = requiredString(polling.jobIdPath, 'polling.jobIdPath', 1024)
    const statusPath = requiredString(polling.statusPath, 'polling.statusPath', 1024)
    dataPathSegments(jobIdPath)
    dataPathSegments(statusPath)
    const intervalMs = polling.intervalMs === undefined ? 1000 : timeout(polling.intervalMs)
    const maxWaitMs = polling.maxWaitMs === undefined ? 120_000 : timeout(polling.maxWaitMs)
    model.polling = { pollUrl, jobIdPath, statusPath, successValues, failureValues, intervalMs, maxWaitMs }
  }
  return model
}

export function autonomy(input: unknown): AutonomyPolicy {
  invariant(input === 'smart' || input === 'always' || input === 'never', 'INVALID_INPUT', 'autonomy must be smart, always, or never.')
  return input
}

export function applyApiFields(model: ModelConfig, params: Record<string, ParameterValue>): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const field of model.fields) {
    if (params[field.key] === undefined) continue
    try { setDataPath(body, field.apiName, params[field.key]) } catch (error) {
      throw new StudioError('INVALID_MODEL', `Could not map parameter ${field.key} to its configured API path.`, 500, { cause: error })
    }
  }
  return body
}

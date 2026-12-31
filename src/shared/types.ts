export type ProviderProtocol = 'openai-images' | 'http-template'
export type AutonomyPolicy = 'smart' | 'always' | 'never'
export type ParameterType = 'text' | 'textarea' | 'number' | 'integer' | 'boolean' | 'select' | 'size'
export type ParameterValue = string | number | boolean

export interface ParameterOption {
  label: string
  value: ParameterValue
}

export interface ParameterField {
  key: string
  apiName: string
  label: string
  type: ParameterType
  required?: boolean
  defaultValue?: ParameterValue
  options?: ParameterOption[]
  min?: number
  max?: number
  step?: number
  description?: string
  advanced?: boolean
  placeholder?: string
}

export interface ReferenceConfig {
  mode: 'none' | 'data-url' | 'base64' | 'image-url-objects' | 'multipart'
  field?: string
  multiple?: boolean
  maxImages?: number
  editEndpoint?: string
}

export interface ResponseConfig {
  type?: 'json' | 'binary' | 'markdown'
  imagesPath?: string
  urlPath?: string
  base64Path?: string
}

export interface PollingConfig {
  jobIdPath: string
  statusPath: string
  pollUrl: string
  successValues: string[]
  failureValues: string[]
  intervalMs?: number
  maxWaitMs?: number
}

export interface ModelConfig {
  id: string
  providerId: string
  name: string
  remoteName: string
  enabled: boolean
  description?: string
  endpoint?: string
  method?: 'POST' | 'PUT' | 'GET'
  promptField?: string
  modelField?: string
  fields: ParameterField[]
  reference: ReferenceConfig
  bodyTemplate?: unknown
  response?: ResponseConfig
  polling?: PollingConfig
}

export interface ProviderConfig {
  id: string
  name: string
  protocol: ProviderProtocol
  baseUrl: string
  apiKey?: string
  enabled: boolean
  authHeader?: string
  authScheme?: string
  authIn?: 'header' | 'query'
  authQueryName?: string
  headers?: Record<string, string>
  timeoutMs?: number
  /** Allow provider-returned image URLs to resolve to loopback/LAN/private addresses. */
  allowPrivateImageDownloads?: boolean
}

export type PublicProvider = Omit<ProviderConfig, 'apiKey' | 'headers'> & {
  hasApiKey: boolean
  headerNames: string[]
}

export interface StudioSettings {
  providers: ProviderConfig[]
  models: ModelConfig[]
  defaultModelId?: string
  imageDirectory: string
  autonomy: AutonomyPolicy
}

export type PublicStudioSettings = Omit<StudioSettings, 'providers'> & {
  providers: PublicProvider[]
}

export interface GalleryImage {
  id: string
  fileName: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number
  width?: number
  height?: number
  prompt: string
  negativePrompt?: string
  providerId?: string
  providerName?: string
  modelId?: string
  modelName?: string
  params: Record<string, ParameterValue>
  source: 'chat' | 'studio' | 'import'
  sessionId?: string
  references?: Array<{ type: string; label: string; role?: string }>
  createdAt: number
  url: string
  /** Small JPEG preview served separately from the full-resolution original. */
  thumbnailUrl?: string
  thumbnailWidth?: number
  thumbnailHeight?: number
}

/** Gallery query shared by the paginated HTTP API and the AI gallery tool. */
export interface GalleryQuery {
  query?: string
  source?: GalleryImage['source']
  /** Matches the real enabled/disabled model id, never the display name. */
  modelId?: string
  offset?: number
  limit?: number
}

/** One page of gallery results: `total` counts every match, before offset/limit. */
export interface GalleryPage {
  images: GalleryImage[]
  total: number
  offset: number
  limit: number
}

/** One searchable prompt-library entry from the bundled snapshot. */
export interface PromptEntry {
  /** Deterministic id derived from category + tag; stable across reloads. */
  id: string
  /** Display name of the source category. */
  category: string
  /** English prompt tag inserted into a positive/negative prompt. */
  tag: string
  /** Chinese label (`z`), falling back to the tag itself. */
  label: string
  /** Alternative Chinese label (`z2`) when the source provides one. */
  alias?: string
  /** Source note (`d`), e.g. usage guidance. */
  description?: string
  /** Source `cat`: the entry is inserted as a Chinese `分类: 值；` line. */
  lineCategory?: string
  /** Category name contains NSFW. */
  adult: boolean
  /** Category name contains 负面; must only go to a negative-prompt field. */
  negative: boolean
}

export interface PromptCategory {
  /** Deterministic id; also accepted by the `category` query parameter. */
  id: string
  /** Source category name; also accepted by the `category` query parameter. */
  label: string
  /** Entry count in this category, independent of the current query. */
  count: number
  adult: boolean
  negative: boolean
}

/** A personal prompt preset (`_presets.json` name → complete prompt text). */
export interface PromptPreset {
  id: string
  name: string
  text: string
}

/**
 * Prompt-library query for the manual creation-page drawer. Every entry and
 * personal preset is returned; `adult` is only an advisory label and never
 * filters the result.
 */
export interface PromptLibraryQuery {
  query?: string
  /** Stable category id or exact category label. */
  category?: string
  offset?: number
  limit?: number
}

/** One prompt-library page; `total` counts matches before offset/limit. */
export interface PromptLibraryPage {
  entries: PromptEntry[]
  total: number
  offset: number
  limit: number
  categories: PromptCategory[]
  presets: PromptPreset[]
  warnings: string[]
}

export interface PublicStudioState {
  settings: PublicStudioSettings
  gallery: GalleryImage[]
  /** Total indexed images, independent of how many `gallery` entries were returned. */
  galleryTotal: number
  dataRoot: string
}

export type ReferenceInput =
  | { type: 'latest'; role?: string }
  | { type: 'message'; messageId: string; attachmentId?: string; role?: string }
  | { type: 'gallery'; id: string; role?: string }
  | { type: 'upload'; name: string; mediaType: string; data: string; role?: string }

export interface GenerateRequest {
  modelId?: string
  prompt: string
  params?: Record<string, ParameterValue>
  references?: ReferenceInput[]
  source: 'chat' | 'studio'
  sessionId?: string
  /**
   * One-time token from a previous confirmation challenge. Required while the
   * `always` autonomy policy is active and absent on the challenging call.
   */
  confirmationToken?: string
}

export interface ResolvedReference {
  data: Uint8Array
  mediaType: string
  name: string
  role?: string
  label: string
}

export interface ImageAttachmentRef {
  attachmentId: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number
  width: number
  height: number
  name?: string
}

export interface GeneratedImage {
  record: GalleryImage
  attachment?: ImageAttachmentRef
}

export interface GenerationResult {
  images: GeneratedImage[]
  modelId: string
  modelName: string
  providerName: string
}

export interface SessionImageInfo {
  messageId: string
  attachmentId: string
  mediaType: string
  width: number
  height: number
  bytes: number
  name?: string
  latest: boolean
}

export interface ApiSuccess<T> {
  ok: true
  data: T
}

export interface ApiFailure {
  ok: false
  error: { code: string; message: string }
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure

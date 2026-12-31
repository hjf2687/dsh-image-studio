import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readFile,
  lstat,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import sharp from 'sharp'
import type {
  GalleryImage,
  GalleryPage,
  GalleryQuery,
  ModelConfig,
  ParameterValue,
  ProviderConfig,
  PublicProvider,
  PublicStudioState,
  StudioSettings,
} from '../shared/types.ts'
import { detectImage, MAX_IMAGE_BYTES } from './image.ts'
import { directChild, safeFileName, verifiedDirectChild } from './paths.ts'
import { autonomy, isRecord, normalizeModel, normalizeProvider } from './validation.ts'
import { invariant, StudioError } from './errors.ts'

export interface StoreOptions {
  dataRoot: string
  maxImageBytes?: number
  /** Test hook for gallery publication failures; production uses node:fs/promises. */
  writeFileImpl?: typeof writeFile
}

export interface SettingsPatch {
  defaultModelId?: string | null
  imageDirectory?: string
  autonomy?: StudioSettings['autonomy']
  moveImages?: boolean
}

export interface SettingsUpdateResult extends PublicStudioState {
  notice?: string
  movedImages?: number
  previousImageDirectory?: string
}

/** Options for reading the public state: only the gallery slice is bounded. */
export interface StateOptions {
  /** Omit for the legacy behavior (every indexed image). */
  galleryLimit?: number
}

export interface DeleteProviderOptions {
  /** Remove the provider's models in the same transaction instead of refusing. */
  cascade?: boolean
}

export interface DeleteProviderResult {
  providerId: string
  removedModelIds: string[]
}

export const THUMBNAIL_MAX_EDGE = 480

export interface SaveGalleryImageInput {
  data: Uint8Array
  prompt: string
  negativePrompt?: string
  provider?: ProviderConfig
  model?: ModelConfig
  params: Record<string, ParameterValue>
  source: GalleryImage['source']
  sessionId?: string
  references?: GalleryImage['references']
}

export interface GalleryFilter {
  query?: string
  modelId?: string
  source?: GalleryImage['source']
  limit?: number
}

/** A default model is only usable when its provider and the model itself are enabled. */
function usableDefaultModelId(settings: StudioSettings, id: string | undefined): boolean {
  if (!id) return false
  const model = settings.models.find(item => item.id === id)
  if (!model || !model.enabled) return false
  const provider = settings.providers.find(item => item.id === model.providerId)
  return provider?.enabled === true
}

/** Drop a default that stopped being usable (deleted/disabled model or provider). */
function clearUnusableDefault(settings: StudioSettings): StudioSettings {
  if (settings.defaultModelId !== undefined && !usableDefaultModelId(settings, settings.defaultModelId)) {
    const next = { ...settings }
    delete next.defaultModelId
    return next
  }
  return settings
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function mediaUrl(fileName: string): string {
  return `/image-studio/media/${encodeURIComponent(fileName)}`
}

function thumbnailFileName(fileName: string): string {
  return `${fileName}.thumb.jpg`
}

function thumbnailUrl(fileName: string): string {
  return `/image-studio/media-thumbnail/${encodeURIComponent(fileName)}`
}

/** Publish a derivative atomically, refusing symlinks and preserving any previous valid copy. */
async function writeThumbnailAtomic(directory: string, fileName: string, data: Uint8Array): Promise<void> {
  const target = directChild(directory, thumbnailFileName(fileName))
  const temporary = directChild(directory, `.${thumbnailFileName(fileName)}.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

async function renderThumbnail(data: Uint8Array, width: number, height: number): Promise<{ data: Uint8Array; width: number; height: number }> {
  const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(width, height))
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))
  const rendered = await sharp(data, { limitInputPixels: 100_000_000, animated: false })
    .rotate().resize(targetWidth, targetHeight, { fit: 'fill' }).jpeg({ quality: 78, mozjpeg: true }).toBuffer()
  return { data: new Uint8Array(rendered), width: targetWidth, height: targetHeight }
}

function publicProvider(provider: ProviderConfig): PublicProvider {
  const { apiKey: _apiKey, headers: _headers, ...safe } = provider
  return {
    ...clone(safe),
    hasApiKey: Boolean(_apiKey),
    headerNames: Object.keys(provider.headers ?? {}),
  }
}

async function writeJsonAtomic(fileName: string, value: unknown): Promise<void> {
  const temporary = path.join(path.dirname(fileName), `.${path.basename(fileName)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await rename(temporary, fileName)
  } catch (error) {
    try { await unlink(temporary) } catch { /* The temporary file may not exist. */ }
    throw error
  }
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  invariant(typeof value === 'string' && value.length <= 4096, 'STORE_CORRUPT', `Invalid ${label} in gallery.json.`, 500)
  return value
}

function loadedGallery(input: unknown): GalleryImage[] {
  invariant(Array.isArray(input), 'STORE_CORRUPT', 'gallery.json must contain an array.', 500)
  const ids = new Set<string>()
  const names = new Set<string>()
  return input.map(item => {
    invariant(isRecord(item), 'STORE_CORRUPT', 'Invalid gallery record.', 500)
    const id = optionalText(item.id, 'id')
    const fileName = optionalText(item.fileName, 'fileName')
    invariant(id && fileName && !ids.has(id) && !names.has(fileName), 'STORE_CORRUPT', 'Duplicate or missing gallery identity.', 500)
    safeFileName(fileName)
    ids.add(id)
    names.add(fileName)
    invariant(['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(item.mediaType)),
      'STORE_CORRUPT', 'Invalid gallery media type.', 500)
    invariant(Number.isSafeInteger(item.bytes) && (item.bytes as number) > 0, 'STORE_CORRUPT', 'Invalid gallery byte count.', 500)
    invariant(typeof item.prompt === 'string' && item.prompt.length <= 32_768, 'STORE_CORRUPT', 'Invalid gallery prompt.', 500)
    invariant(['chat', 'studio', 'import'].includes(String(item.source)), 'STORE_CORRUPT', 'Invalid gallery source.', 500)
    invariant(typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0,
      'STORE_CORRUPT', 'Invalid gallery timestamp.', 500)
    invariant(isRecord(item.params), 'STORE_CORRUPT', 'Invalid gallery parameters.', 500)
    const params: Record<string, ParameterValue> = {}
    for (const [key, value] of Object.entries(item.params)) {
      invariant(['string', 'number', 'boolean'].includes(typeof value), 'STORE_CORRUPT', 'Invalid gallery parameter value.', 500)
      params[key] = value as ParameterValue
    }
    const record: GalleryImage = {
      id,
      fileName,
      mediaType: item.mediaType as GalleryImage['mediaType'],
      bytes: item.bytes as number,
      prompt: item.prompt,
      params,
      source: item.source as GalleryImage['source'],
      createdAt: item.createdAt,
      url: mediaUrl(fileName),
      ...optionalText(item.thumbnailUrl, 'thumbnailUrl') !== undefined ? { thumbnailUrl: optionalText(item.thumbnailUrl, 'thumbnailUrl')! } : {},
      ...typeof item.thumbnailWidth === 'number' && Number.isInteger(item.thumbnailWidth) && item.thumbnailWidth > 0
        ? { thumbnailWidth: item.thumbnailWidth as number } : {},
      ...typeof item.thumbnailHeight === 'number' && Number.isInteger(item.thumbnailHeight) && item.thumbnailHeight > 0
        ? { thumbnailHeight: item.thumbnailHeight as number } : {},
    }
    for (const key of ['negativePrompt', 'providerId', 'providerName', 'modelId', 'modelName', 'sessionId'] as const) {
      const value = optionalText(item[key], key)
      if (value !== undefined) record[key] = value
    }
    for (const key of ['width', 'height'] as const) {
      if (item[key] !== undefined) {
        invariant(Number.isInteger(item[key]) && (item[key] as number) > 0, 'STORE_CORRUPT', `Invalid gallery ${key}.`, 500)
        record[key] = item[key] as number
      }
    }
    if (item.references !== undefined) {
      invariant(Array.isArray(item.references), 'STORE_CORRUPT', 'Invalid gallery references.', 500)
      record.references = item.references.map(reference => {
        invariant(isRecord(reference) && typeof reference.type === 'string' && typeof reference.label === 'string',
          'STORE_CORRUPT', 'Invalid gallery reference.', 500)
        return {
          type: reference.type,
          label: reference.label,
          ...typeof reference.role === 'string' ? { role: reference.role } : {},
        }
      })
    }
    return record
  })
}

export class Store {
  readonly dataRoot: string
  readonly settingsFile: string
  readonly galleryFile: string
  private readonly maxImageBytes: number
  private readonly writeFileImpl: typeof writeFile
  private settings!: StudioSettings
  private settingsRevision = 0
  private gallery: GalleryImage[] = []
  private initialized = false
  private mutationTail: Promise<void> = Promise.resolve()

  constructor(options: StoreOptions) {
    invariant(path.isAbsolute(options.dataRoot), 'INVALID_DATA_ROOT', 'Image Studio data root must be absolute.')
    this.dataRoot = path.resolve(options.dataRoot)
    this.settingsFile = path.join(this.dataRoot, 'settings.json')
    this.galleryFile = path.join(this.dataRoot, 'gallery.json')
    this.maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES
    this.writeFileImpl = options.writeFileImpl ?? writeFile
  }

  async init(): Promise<void> {
    await mkdir(this.dataRoot, { recursive: true, mode: 0o700 })
    let settingsInput: unknown
    let galleryInput: unknown
    try { settingsInput = JSON.parse(await readFile(this.settingsFile, 'utf8')) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (error instanceof SyntaxError) throw new StudioError('STORE_CORRUPT', 'settings.json is not valid JSON.', 500)
        throw error
      }
    }
    try { galleryInput = JSON.parse(await readFile(this.galleryFile, 'utf8')) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (error instanceof SyntaxError) throw new StudioError('STORE_CORRUPT', 'gallery.json is not valid JSON.', 500)
        throw error
      }
    }
    const defaultDirectory = path.join(this.dataRoot, 'images')
    if (settingsInput === undefined) {
      this.settings = { providers: [], models: [], imageDirectory: defaultDirectory, autonomy: 'smart' }
      await writeJsonAtomic(this.settingsFile, this.settings)
    } else {
      invariant(isRecord(settingsInput), 'STORE_CORRUPT', 'settings.json must contain an object.', 500)
      const providers = Array.isArray(settingsInput.providers)
        ? settingsInput.providers.map(provider => normalizeProvider(provider))
        : []
      const models = Array.isArray(settingsInput.models)
        ? settingsInput.models.map(model => normalizeModel(model, providers, undefined, { validatePollingOrigin: false }))
        : []
      const imageDirectory = settingsInput.imageDirectory ?? defaultDirectory
      invariant(typeof imageDirectory === 'string' && path.isAbsolute(imageDirectory),
        'STORE_CORRUPT', 'settings.json imageDirectory must be absolute.', 500)
      this.settings = {
        providers,
        models,
        imageDirectory: path.resolve(imageDirectory),
        autonomy: autonomy(settingsInput.autonomy ?? 'smart'),
      }
      const defaultModelId = optionalText(settingsInput.defaultModelId, 'defaultModelId')
      // A persisted default may point at a model/provider that was later disabled; it is
      // only restored when it is still usable.
      if (defaultModelId && usableDefaultModelId(this.settings, defaultModelId)) this.settings.defaultModelId = defaultModelId
    }
    this.gallery = galleryInput === undefined ? [] : loadedGallery(galleryInput)
    if (galleryInput === undefined) await writeJsonAtomic(this.galleryFile, this.gallery)
    await mkdir(this.settings.imageDirectory, { recursive: true })
    this.initialized = true
  }

  private ready(): void {
    invariant(this.initialized, 'STORE_NOT_READY', 'Image Studio Store is not initialized.', 500)
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    this.ready()
    const result = this.mutationTail.then(operation, operation)
    this.mutationTail = result.then(() => undefined, () => undefined)
    return result
  }

  private async persistSettings(next: StudioSettings): Promise<void> {
    await writeJsonAtomic(this.settingsFile, next)
    this.settings = next
    // Every settings mutation is a new configuration version. Confirmation tokens bind
    // to it, so switching the default model (or editing anything else) invalidates a
    // token issued against the previous configuration.
    this.settingsRevision += 1
  }

  private async persistGallery(next: GalleryImage[]): Promise<void> {
    await writeJsonAtomic(this.galleryFile, next)
    this.gallery = next
  }

  getSettings(): StudioSettings {
    this.ready()
    return clone(this.settings)
  }

  /** Current configuration version; bumped on every persisted settings mutation. */
  getSettingsRevision(): number {
    this.ready()
    return this.settingsRevision
  }

  /** Consistent settings + revision pair, used to bind confirmation fingerprints. */
  getSettingsSnapshot(): { settings: StudioSettings; revision: number } {
    this.ready()
    return { settings: clone(this.settings), revision: this.settingsRevision }
  }

  getState(options: StateOptions = {}): PublicStudioState {
    this.ready()
    const galleryTotal = this.gallery.length
    const limit = options.galleryLimit
    const ordered = limit === undefined
      ? [...this.gallery].sort((left, right) => right.createdAt - left.createdAt)
      : [...this.gallery].sort((left, right) => right.createdAt - left.createdAt).slice(0, Math.max(0, limit))
    return {
      settings: {
        ...clone({ ...this.settings, providers: [] }),
        providers: this.settings.providers.map(publicProvider),
        models: clone(this.settings.models),
      },
      gallery: clone(ordered),
      galleryTotal,
      dataRoot: this.dataRoot,
    }
  }

  getGalleryImage(id: string): GalleryImage {
    this.ready()
    const image = this.gallery.find(item => item.id === id)
    invariant(image, 'GALLERY_NOT_FOUND', 'Gallery image not found.', 404)
    return clone(image)
  }

  /**
   * One page of the gallery plus the count of every match before pagination.
   * `modelId` filters on the stored real model id, never on a display name.
   */
  queryGallery(query: GalleryQuery = {}): GalleryPage {
    this.ready()
    const offset = query.offset ?? 0
    const limit = query.limit ?? 100
    const needle = query.query?.trim().toLocaleLowerCase()
    const matches = this.gallery
      .filter(image => !needle || `${image.prompt}\n${image.modelName ?? ''}\n${image.providerName ?? ''}\n${image.fileName}`.toLocaleLowerCase().includes(needle))
      .filter(image => !query.modelId || image.modelId === query.modelId)
      .filter(image => !query.source || image.source === query.source)
      .sort((left, right) => right.createdAt - left.createdAt)
    return {
      images: clone(matches.slice(offset, offset + limit)),
      total: matches.length,
      offset,
      limit,
    }
  }

  listGallery(filter: GalleryFilter = {}): GalleryImage[] {
    return this.queryGallery({
      ...filter.query !== undefined ? { query: filter.query } : {},
      ...filter.modelId !== undefined ? { modelId: filter.modelId } : {},
      ...filter.source !== undefined ? { source: filter.source } : {},
      limit: filter.limit ?? 100,
    }).images
  }

  async addProvider(input: unknown): Promise<PublicProvider> {
    return this.exclusive(async () => {
      const provider = normalizeProvider(input)
      invariant(!this.settings.providers.some(item => item.id === provider.id), 'PROVIDER_EXISTS', 'Provider id already exists.', 409)
      await this.persistSettings({ ...this.settings, providers: [...this.settings.providers, provider] })
      return publicProvider(provider)
    })
  }

  async updateProvider(id: string, input: unknown): Promise<PublicProvider> {
    return this.exclusive(async () => {
      const existing = this.settings.providers.find(item => item.id === id)
      invariant(existing, 'PROVIDER_NOT_FOUND', 'Provider not found.', 404)
      const provider = normalizeProvider(input, existing)
      const next = clearUnusableDefault({
        ...this.settings,
        providers: this.settings.providers.map(item => item.id === id ? provider : item),
      })
      await this.persistSettings(next)
      return publicProvider(provider)
    })
  }

  /**
   * Delete a provider. Without `cascade`, dependent models make this a 409 so nothing is
   * half-removed. With `cascade` (what the Web editor always declares) the provider and
   * its models are removed in one settings write, and a default model that belonged to
   * them is cleared in that same transaction.
   */
  async deleteProvider(id: string, options: DeleteProviderOptions = {}): Promise<DeleteProviderResult> {
    return this.exclusive(async () => {
      invariant(this.settings.providers.some(item => item.id === id), 'PROVIDER_NOT_FOUND', 'Provider not found.', 404)
      const removedModelIds = this.settings.models.filter(model => model.providerId === id).map(model => model.id)
      if (removedModelIds.length > 0 && options.cascade !== true) {
        throw new StudioError('PROVIDER_IN_USE',
          `Provider still owns ${removedModelIds.length} model(s). Retry with cascade: true to delete the provider and its models together.`, 409)
      }
      const removed = new Set(removedModelIds)
      const next = clearUnusableDefault({
        ...this.settings,
        providers: this.settings.providers.filter(item => item.id !== id),
        models: this.settings.models.filter(model => !removed.has(model.id)),
      })
      await this.persistSettings(next)
      return { providerId: id, removedModelIds }
    })
  }

  async addModel(input: unknown): Promise<ModelConfig> {
    return this.exclusive(async () => {
      const model = normalizeModel(input, this.settings.providers)
      invariant(!this.settings.models.some(item => item.id === model.id), 'MODEL_EXISTS', 'Model id already exists.', 409)
      await this.persistSettings({ ...this.settings, models: [...this.settings.models, model] })
      return clone(model)
    })
  }

  async updateModel(id: string, input: unknown): Promise<ModelConfig> {
    return this.exclusive(async () => {
      const existing = this.settings.models.find(item => item.id === id)
      invariant(existing, 'MODEL_NOT_FOUND', 'Model not found.', 404)
      const model = normalizeModel(input, this.settings.providers, existing)
      const next = clearUnusableDefault({
        ...this.settings,
        models: this.settings.models.map(item => item.id === id ? model : item),
      })
      await this.persistSettings(next)
      return clone(model)
    })
  }

  async deleteModel(id: string): Promise<void> {
    return this.exclusive(async () => {
      invariant(this.settings.models.some(item => item.id === id), 'MODEL_NOT_FOUND', 'Model not found.', 404)
      const next = clearUnusableDefault({ ...this.settings, models: this.settings.models.filter(item => item.id !== id) })
      await this.persistSettings(next)
    })
  }

  async updateSettings(patch: SettingsPatch): Promise<SettingsUpdateResult> {
    return this.exclusive(async () => {
      const next = clone(this.settings)
      if (patch.defaultModelId !== undefined) {
        if (patch.defaultModelId === null || patch.defaultModelId === '') delete next.defaultModelId
        else {
          invariant(typeof patch.defaultModelId === 'string' && usableDefaultModelId(next, patch.defaultModelId),
            'MODEL_NOT_FOUND', 'Default model must exist, be enabled, and belong to an enabled provider.', 404)
          next.defaultModelId = patch.defaultModelId
        }
      }
      if (patch.autonomy !== undefined) next.autonomy = autonomy(patch.autonomy)
      const previousDirectory = next.imageDirectory
      let newDirectory = previousDirectory
      if (patch.imageDirectory !== undefined) {
        invariant(typeof patch.imageDirectory === 'string' && path.isAbsolute(patch.imageDirectory),
          'INVALID_IMAGE_DIRECTORY', 'imageDirectory must be an absolute path.')
        newDirectory = path.resolve(patch.imageDirectory)
      }
      invariant(patch.moveImages === undefined || typeof patch.moveImages === 'boolean', 'INVALID_INPUT', 'moveImages must be boolean.')
      const changed = newDirectory !== previousDirectory
      if (changed && patch.moveImages) {
        const copied = await this.migrateGallery(previousDirectory, newDirectory)
        next.imageDirectory = newDirectory
        try {
          await this.persistSettings(next)
        } catch (error) {
          await Promise.all(copied.map(file => unlink(file).catch(() => undefined)))
          throw error
        }
        const cleanupFailures = await this.removeOldCopies(previousDirectory)
        return {
          ...this.getState(),
          movedImages: copied.length,
          previousImageDirectory: previousDirectory,
          notice: cleanupFailures.length
            ? `Gallery moved to ${newDirectory}. ${cleanupFailures.length} old file(s) could not be removed; the active gallery is complete, but duplicate old copies remain.`
            : `Moved ${copied.length} indexed image(s) to ${newDirectory}; media links remain unchanged.`,
        }
      }
      if (changed) {
        await mkdir(newDirectory, { recursive: true })
        next.imageDirectory = newDirectory
        await this.persistSettings(next)
        return {
          ...this.getState(),
          previousImageDirectory: previousDirectory,
          movedImages: 0,
          notice: `Image directory changed without moving files. Old images remain in ${previousDirectory}; existing index entries will be unavailable until their files are placed directly in ${newDirectory}.`,
        }
      }
      await this.persistSettings(next)
      return { ...this.getState(), movedImages: 0 }
    })
  }

  private async migrateGallery(oldDirectory: string, newDirectory: string): Promise<string[]> {
    await mkdir(newDirectory, { recursive: true })
    const sources = this.gallery.map(image => ({ image, source: directChild(oldDirectory, image.fileName) }))
    try {
      for (const { image, source } of sources) {
        await verifiedDirectChild(oldDirectory, image.fileName)
        const details = await stat(source)
        invariant(details.isFile() && details.size <= this.maxImageBytes, 'IMAGE_MIGRATION_FAILED', `Cannot migrate ${image.fileName}: missing, invalid, or too large.`, 409)
        const destination = directChild(newDirectory, image.fileName)
        try {
          await stat(destination)
          throw new StudioError('IMAGE_MIGRATION_CONFLICT', `Destination already contains ${image.fileName}; no settings were changed.`, 409)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    } catch (error) {
      if (error instanceof StudioError) throw error
      throw new StudioError('IMAGE_MIGRATION_FAILED', 'Source gallery could not be read completely; no settings or files were changed.', 409, { cause: error })
    }
    const copied: string[] = []
    try {
      for (const { image, source } of sources) {
        const destination = directChild(newDirectory, image.fileName)
        await copyFile(source, destination, fsConstants.COPYFILE_EXCL)
        copied.push(destination)
      }
    } catch (error) {
      await Promise.all(copied.map(file => unlink(file).catch(() => undefined)))
      throw new StudioError('IMAGE_MIGRATION_FAILED', 'Could not copy the complete gallery; settings were not changed and copied files were rolled back.', 409, { cause: error })
    }
    return copied
  }

  private async removeOldCopies(oldDirectory: string): Promise<string[]> {
    const failed: string[] = []
    for (const image of this.gallery) {
      try {
        await unlink(directChild(oldDirectory, image.fileName))
        if (image.thumbnailUrl) {
          try { await unlink(directChild(oldDirectory, thumbnailFileName(image.fileName))) } catch { /* Optional derivative. */ }
        }
      } catch { failed.push(image.fileName) }
    }
    return failed
  }

  async saveImage(input: SaveGalleryImageInput): Promise<GalleryImage> {
    const [record] = await this.saveImages([input])
    return record!
  }

  /** Publish one atomic gallery-index batch only after every input has passed validation. */
  async saveImages(inputs: SaveGalleryImageInput[]): Promise<GalleryImage[]> {
    if (inputs.length === 0) return []
    return this.exclusive(async () => {
      // Prepare and validate every item first, including thumbnails. No file is published
      // until the whole batch is ready.
      const prepared: Array<{ input: SaveGalleryImageInput; info: ReturnType<typeof detectImage>; fileName: string; target: string; thumbnailTarget: string; thumbnail?: { data: Uint8Array; width: number; height: number } }> = []
      for (const input of inputs) {
        invariant(typeof input.prompt === 'string' && input.prompt.length <= 32_768, 'INVALID_INPUT', 'Invalid image prompt.')
        invariant(['chat', 'studio', 'import'].includes(input.source), 'INVALID_INPUT', 'Invalid gallery source.')
        const info = detectImage(input.data, this.maxImageBytes)
        const fileName = `${Date.now()}-${randomUUID()}.${info.extension}`
        const thumbnail = await renderThumbnail(input.data, info.width, info.height).catch(() => undefined)
        prepared.push({
          input, info, fileName,
          target: directChild(this.settings.imageDirectory, fileName),
          thumbnailTarget: directChild(this.settings.imageDirectory, thumbnailFileName(fileName)),
          ...thumbnail ? { thumbnail } : {},
        })
      }
      const records: GalleryImage[] = prepared.map(({ input, info, fileName, thumbnail }) => ({
        id: randomUUID(), fileName, mediaType: info.mediaType, bytes: input.data.byteLength,
        width: info.width, height: info.height, prompt: input.prompt,
        ...input.negativePrompt ? { negativePrompt: input.negativePrompt } : {},
        ...input.provider ? { providerId: input.provider.id, providerName: input.provider.name } : {},
        ...input.model ? { modelId: input.model.id, modelName: input.model.name } : {},
        params: clone(input.params), source: input.source,
        ...input.sessionId ? { sessionId: input.sessionId } : {},
        ...input.references?.length ? { references: clone(input.references) } : {},
        createdAt: Date.now(), url: mediaUrl(fileName),
        ...thumbnail ? { thumbnailUrl: thumbnailUrl(fileName), thumbnailWidth: thumbnail.width, thumbnailHeight: thumbnail.height } : {},
      }))
      await mkdir(this.settings.imageDirectory, { recursive: true })
      // Register before writing: ENOSPC/EIO can leave a created or partially written file
      // behind even though writeFile rejects, and that path still needs cleanup.
      const written: string[] = prepared.flatMap(item => [item.target, ...item.thumbnail ? [item.thumbnailTarget] : []])
      try {
        for (const item of prepared) {
          await this.writeFileImpl(item.target, item.input.data, { flag: 'wx', mode: 0o600 })
          if (item.thumbnail) await writeThumbnailAtomic(this.settings.imageDirectory, item.fileName, item.thumbnail.data)
        }
        await this.persistGallery([...this.gallery, ...records])
      } catch (error) {
        await Promise.all(written.map(file => unlink(file).catch(() => undefined)))
        throw error
      }
      return clone(records)
    })
  }

  private async mediaPath(fileName: string): Promise<{ record: GalleryImage; path: string }> {
    safeFileName(fileName)
    const record = this.gallery.find(item => item.fileName === fileName)
    invariant(record, 'MEDIA_NOT_INDEXED', 'Only filenames present in the gallery index can be served.', 404)
    const filePath = await verifiedDirectChild(this.settings.imageDirectory, fileName)
    const details = await stat(filePath)
    invariant(details.isFile() && details.size <= this.maxImageBytes, 'MEDIA_UNAVAILABLE', 'Gallery media is unavailable or exceeds the size limit.', 409)
    return { record, path: filePath }
  }

  async readMedia(fileName: string): Promise<{ record: GalleryImage; data: Uint8Array }> {
    this.ready()
    const { record, path: filePath } = await this.mediaPath(fileName)
    const data = await readFile(filePath)
    const info = detectImage(data, this.maxImageBytes)
    invariant(info.mediaType === record.mediaType && data.byteLength === record.bytes
      && (record.width === undefined || info.width === record.width)
      && (record.height === undefined || info.height === record.height),
      'MEDIA_MISMATCH', 'Gallery media bytes no longer match their index metadata.', 409)
    return { record: clone(record), data }
  }

  /** Thumbnails are JPEG derivatives; an absent file simply falls back to the original. */
  async readThumbnail(fileName: string): Promise<{ data: Uint8Array } | undefined> {
    this.ready()
    const record = this.gallery.find(item => item.fileName === fileName && item.thumbnailUrl)
    if (!record?.thumbnailUrl) return undefined
    try {
      const filePath = await verifiedDirectChild(this.settings.imageDirectory, thumbnailFileName(fileName))
      const details = await lstat(filePath)
      if (!details.isFile() || details.isSymbolicLink() || details.size <= 0 || details.size > 1024 * 1024) return undefined
      const data = await readFile(filePath)
      try {
        const info = detectImage(data, 1024 * 1024)
        if (info.mediaType !== 'image/jpeg') return undefined
      } catch { return undefined }
      return { data }
    } catch {
      return undefined
    }
  }

  async readGalleryReference(id: string): Promise<{ record: GalleryImage; data: Uint8Array }> {
    const record = this.getGalleryImage(id)
    return this.readMedia(record.fileName)
  }

  async deleteImage(id: string, deleteFile: boolean): Promise<{ image: GalleryImage; fileDeleted: boolean; notice?: string }> {
    return this.exclusive(async () => {
      const record = this.getGalleryImage(id)
      let filePath: string | undefined
      if (deleteFile) {
        try { filePath = (await this.mediaPath(record.fileName)).path } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof StudioError && error.status === 404)) throw error
        }
      }
      const previousGallery = this.gallery
      await this.persistGallery(this.gallery.filter(item => item.id !== id))
      if (!deleteFile || filePath === undefined) {
        return {
          image: record,
          fileDeleted: false,
          ...deleteFile ? { notice: 'Index entry removed; its file was already missing.' } : {},
        }
      }
      try {
        await unlink(filePath)
        if (record.thumbnailUrl) {
          try { await unlink(directChild(this.settings.imageDirectory, thumbnailFileName(record.fileName))) } catch { /* Optional derivative. */ }
        }
        return { image: record, fileDeleted: true }
      } catch (error) {
        // Restore the committed index if the file could not be removed. ENOENT and the
        // guarded-path 404 retain their historical idempotent deletion semantics.
        try { await this.persistGallery(previousGallery) } catch (rollbackError) {
          throw new StudioError('GALLERY_DELETE_FAILED',
            'Image file removal failed and the gallery index could not be restored.', 500,
            { cause: rollbackError })
        }
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof StudioError && error.status === 404)) throw error
        return {
          image: record,
          fileDeleted: false,
          notice: 'Index entry removed; its file was already missing.',
        }
      }
    })
  }

  async scan(): Promise<{ added: number; updated: number; total: number; state: PublicStudioState }> {
    return this.exclusive(async () => {
      await mkdir(this.settings.imageDirectory, { recursive: true })
      const entries = await readdir(this.settings.imageDirectory, { withFileTypes: true })
      const next = clone(this.gallery)
      let added = 0
      let updated = 0
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.endsWith('.thumb.jpg') || !/\.(?:png|jpe?g|webp|gif)$/i.test(entry.name)) continue
        try { safeFileName(entry.name) } catch { continue }
        const filePath = directChild(this.settings.imageDirectory, entry.name)
        try {
          const details = await stat(filePath)
          if (!details.isFile() || details.size <= 0 || details.size > this.maxImageBytes) continue
          const data = await readFile(filePath)
          const info = detectImage(data, this.maxImageBytes)
          const index = next.findIndex(image => image.fileName === entry.name)
          if (index >= 0) {
            const old = next[index]!
            const url = mediaUrl(entry.name)
            // Rescanning an unchanged file used to bump `updated` and rewrite gallery.json
            // on every scan; only a real metadata change is worth persisting.
            const changed = old.mediaType !== info.mediaType || old.bytes !== data.byteLength
              || old.width !== info.width || old.height !== info.height || old.url !== url
            if (!changed && old.thumbnailUrl && await this.readThumbnail(entry.name)) continue
            const thumbnail = await renderThumbnail(data, info.width, info.height).catch(() => undefined)
            if (thumbnail) {
              try { await writeThumbnailAtomic(this.settings.imageDirectory, entry.name, thumbnail.data) } catch { /* Keep gallery indexing usable. */ }
            }
            if (changed || Boolean(old.thumbnailUrl) !== Boolean(thumbnail)) {
              next[index] = {
                ...old,
                mediaType: info.mediaType,
                bytes: data.byteLength,
                width: info.width,
                height: info.height,
                url,
                ...thumbnail ? { thumbnailUrl: thumbnailUrl(entry.name), thumbnailWidth: thumbnail.width, thumbnailHeight: thumbnail.height } : {},
              }
              updated += 1
            }
          } else {
            const thumbnail = await renderThumbnail(data, info.width, info.height).catch(() => undefined)
            if (thumbnail) {
              try { await writeThumbnailAtomic(this.settings.imageDirectory, entry.name, thumbnail.data) } catch { /* Keep gallery indexing usable. */ }
            }
            next.push({
              id: randomUUID(), fileName: entry.name, mediaType: info.mediaType, bytes: data.byteLength,
              width: info.width, height: info.height, prompt: '', params: {}, source: 'import',
              createdAt: Math.max(1, Math.floor(details.birthtimeMs || details.mtimeMs)), url: mediaUrl(entry.name),
              ...thumbnail ? { thumbnailUrl: thumbnailUrl(entry.name), thumbnailWidth: thumbnail.width, thumbnailHeight: thumbnail.height } : {},
            })
            added += 1
          }
        } catch {
          // Unreadable, non-image, and racing directory entries are simply not importable.
        }
      }
      if (added || updated) await this.persistGallery(next)
      return { added, updated, total: next.length, state: this.getState() }
    })
  }
}

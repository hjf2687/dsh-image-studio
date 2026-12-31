import os from 'node:os'
import path from 'node:path'
import type { ConnectionResolver, ConnectionService, HostContext } from './context.ts'
import { ConfirmationLedger } from './confirm.ts'
import { ImageGenerator } from './generator.ts'
import { loadPromptLibrary, type PromptLibrary } from './prompt-library.ts'
import { registerHttpRoutes } from './routes.ts'
import { Store } from './store.ts'
import { registerTools } from './tools.ts'

export const name = 'dsh-image-studio'
export const inject = ['tools', 'webServer', 'attachments'] as const

export interface ImageStudioOptions {
  /** Tests inject a temporary root; production always uses DSH_HOME or ~/.dsh. */
  dataRoot?: string
  maxImageBytes?: number
  fetchImpl?: typeof fetch
  /** Optional authenticated-route gate, read from the Host's Connection service. */
  connection?: ConnectionService | ConnectionResolver
  /** Override the bundled snapshot directory (tests only; production uses the package snapshot). */
  promptLibraryDirectory?: string
}

export interface ImageStudioRuntime {
  store: Store
  generator: ImageGenerator
  /** Bundled prompt library snapshot; loaded at startup, independent of ComfyUI. */
  promptLibrary: PromptLibrary
  dispose(): void
}

export function defaultDataRoot(): string {
  const home = process.env.DSH_HOME?.trim()
  return path.join(home ? path.resolve(home) : path.join(os.homedir(), '.dsh'), 'image-studio')
}

export async function createImageStudio(ctx: HostContext, options: ImageStudioOptions = {}): Promise<ImageStudioRuntime> {
  const store = new Store({ dataRoot: options.dataRoot ?? defaultDataRoot(), maxImageBytes: options.maxImageBytes })
  await store.init()
  // Production always loads the packaged data snapshot; the source plugin is never needed at runtime.
  // User preset edits live in the writable data root, so a plugin upgrade/snapshot sync cannot
  // silently overwrite the user's own presets: the snapshot file is only the initial baseline.
  const promptLibrary = await loadPromptLibrary({
    ...options.promptLibraryDirectory === undefined ? {} : { directory: options.promptLibraryDirectory },
    presetsFile: path.join(store.dataRoot, 'prompt-presets.json'),
  })
  const generator = new ImageGenerator(store, ctx.attachments, {
    maxImageBytes: options.maxImageBytes,
    fetchImpl: options.fetchImpl,
    confirmations: new ConfirmationLedger(),
  })
  let disposeRoutes: (() => void) | undefined
  let disposeTools: (() => void) | undefined
  try {
    disposeRoutes = registerHttpRoutes(ctx, store, generator, options.connection, promptLibrary)
    disposeTools = registerTools(ctx, store, generator)
  } catch (error) {
    disposeTools?.()
    disposeRoutes?.()
    throw error
  }
  let disposed = false
  return {
    store,
    generator,
    promptLibrary,
    dispose() {
      if (disposed) return
      disposed = true
      disposeTools?.()
      disposeRoutes?.()
    },
  }
}

export async function apply(ctx: HostContext): Promise<() => void> {
  // Read Connection only through ctx.get(): accessing `ctx.connection` as a property throws
  // `cannot get property "connection" without inject` when this plugin's fiber does not inject
  // it, and `??` cannot guard a getter that throws. Cordis documents get() as the optional read.
  // Never spread the live Context either: services resolve through get(), not own enumerable
  // properties, so `{ ...ctx }` silently drops tools/webServer/attachments.
  //
  // The read is deferred to each request rather than taken here: DSH activates plugins
  // concurrently and Connection's own apply() awaits a credential read before providing the
  // service, so a cold start may finish this plugin while Connection is still absent. Latching
  // that undefined here served 503 until the plugin was manually reloaded. Deferring keeps the
  // fail-closed behavior for a Host that genuinely never provides Connection while letting one
  // that is merely slower become available on the next request.
  const connection: ConnectionResolver = () => readConnection(ctx)
  return (await createImageStudio(ctx, { connection })).dispose
}

/** Read DSH's Connection service from the live Cordis context, when this Host provides it. */
function readConnection(ctx: HostContext): ConnectionService | undefined {
  const read = (ctx as { get?: (key: string) => unknown }).get
  if (typeof read !== 'function') return undefined
  // Cordis's get() must be called with the Context as its receiver.
  const service = read.call(ctx, 'connection') as Partial<ConnectionService> | undefined
  return typeof service?.requestRejection === 'function' ? service as ConnectionService : undefined
}

export { Store } from './store.ts'
export type {
  DeleteProviderOptions,
  DeleteProviderResult,
  GalleryFilter,
  SaveGalleryImageInput,
  SettingsPatch,
  SettingsUpdateResult,
  StateOptions,
  StoreOptions,
} from './store.ts'
export type { GalleryPage, GalleryQuery, PromptCategory, PromptEntry, PromptLibraryPage, PromptLibraryQuery, PromptPreset } from '../shared/types.ts'
export { ImageGenerator, normalizeGenerateRequest } from './generator.ts'
export type { GenerateOptions, ImageGeneratorOptions } from './generator.ts'
export {
  createHttpHandler,
  registerHttpRoutes,
  API_PREFIX,
  MAX_HTTP_BODY_BYTES,
  GALLERY_DEFAULT_LIMIT,
  GALLERY_MAX_LIMIT,
  PROMPT_LIBRARY_DEFAULT_LIMIT,
  PROMPT_LIBRARY_MAX_LIMIT,
  STATE_MAX_GALLERY_LIMIT,
} from './routes.ts'
export {
  PromptLibrary,
  loadPromptLibrary,
  mergePromptLibraryFiles,
  resolvePromptLibraryDirectory,
  PROMPT_LIBRARY_BASE_FILE,
  PROMPT_LIBRARY_MAX_PRESETS,
  PROMPT_LIBRARY_PRESETS_FILE,
  PROMPT_LIBRARY_PRESET_NAME_MAX,
  PROMPT_LIBRARY_PRESET_TEXT_MAX,
  PROMPT_LIBRARY_SNAPSHOT_DIRECTORY,
} from './prompt-library.ts'
export type { LoadPromptLibraryOptions, PromptLibrarySnapshot } from './prompt-library.ts'
export { ConfirmationLedger, requestFingerprint, resolvedReferenceFingerprint, CONFIRMATION_TTL_MS } from './confirm.ts'
export type { FingerprintContext } from './confirm.ts'
export {
  assertPublicDownloadTarget,
  createPinnedLookup,
  isPrivateAddress,
  requestImageHop,
  resolveValidatedAddresses,
  MAX_IMAGE_REDIRECTS,
} from './network.ts'
export type { AddressLookup, ImageHopOptions, ImageHopResult, ResolvedAddress } from './network.ts'
export { createTools, registerTools } from './tools.ts'
export { deriveSessionImages, readSessionImages } from './session.ts'
export { detectImage, decodeBase64, decodeDataUrl, MAX_IMAGE_BYTES, MAX_RESPONSE_BYTES } from './image.ts'
export { validateParams, normalizeModel, normalizeProvider, applyApiFields } from './validation.ts'
export { renderTemplate, renderTemplateString, flattenQuery, extractMarkdownImageUrls } from './template.ts'
export { StudioError, publicError, sanitizeDiagnostic } from './errors.ts'
export type { HostContext, ConnectionService, ConnectionTrustRequest, ConnectionRequestRejection, ToolDefinition, ToolExecution, SessionHandle, AttachmentService } from './context.ts'

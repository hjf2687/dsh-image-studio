import type { AutonomyPolicy, GenerateRequest, GenerationResult, GalleryImage } from '../shared/types.ts'
import type { HostContext, ToolDefinition, ToolExecution } from './context.ts'
import { invariant } from './errors.ts'
import { ImageGenerator, normalizeGenerateRequest } from './generator.ts'
import { deriveSessionImages } from './session.ts'
import type { Store } from './store.ts'
import { isRecord, objectInput } from './validation.ts'

const openObject = { type: 'object', additionalProperties: true }
const imagesOutput = {
  type: 'object',
  properties: { images: { type: 'array', items: openObject } },
  required: ['images'],
  additionalProperties: false,
}

function argsObject(args: unknown, allowed: string[] = []): Record<string, unknown> {
  const value = objectInput(args, 'Tool arguments')
  for (const key of Object.keys(value)) invariant(allowed.includes(key), 'INVALID_ARGS', `Unknown tool argument: ${key}.`)
  return value
}

function text(value: unknown): Array<Record<string, unknown>> {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

function canonical<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function confirmation(policy: AutonomyPolicy): string {
  if (policy === 'always') return 'Always ask for explicit user confirmation before every paid or unpaid image-generation call; do not generate until the user confirms.'
  if (policy === 'never') return 'Never add a confirmation step: execute a valid generation request directly when the user asks for it.'
  return 'Smart policy: explicit user instructions are executed directly. For proactive creation with ambiguous intent, unusual cost or quantity, or likely mismatch with user expectations, ask first when useful. Do not ask mechanically every time, and do not avoid all questions.'
}

const generateOutputSchema = {
  type: 'object',
  properties: {
    images: {
      type: 'array',
      items: {
        type: 'object',
        properties: { record: openObject, attachment: openObject },
        required: ['record'],
        additionalProperties: false,
      },
    },
    modelId: { type: 'string' },
    modelName: { type: 'string' },
    providerName: { type: 'string' },
  },
  required: ['images', 'modelId', 'modelName', 'providerName'],
  additionalProperties: false,
}

function presentation(value: GenerationResult): unknown {
  return {
    images: value.images.map(image => ({
      id: image.record.id,
      fileName: image.record.fileName,
      url: image.record.url,
      mediaType: image.record.mediaType,
      width: image.attachment?.width ?? image.record.width ?? 0,
      height: image.attachment?.height ?? image.record.height ?? 0,
      bytes: image.record.bytes,
      prompt: image.record.prompt,
      modelName: image.record.modelName ?? value.modelName,
    })),
  }
}

function galleryLines(images: GalleryImage[]): string {
  if (!images.length) return 'No gallery images matched.'
  return images.map(image => `${image.id} | ${image.fileName} | ${image.modelName ?? image.source} | ${image.prompt || '(imported image)'}`).join('\n')
}

export function createTools(store: Store, generator: ImageGenerator): ToolDefinition[] {
  return [
    {
      name: 'image_studio_catalog',
      description: 'List enabled Image Studio models, dynamic parameter fields, reference modes, default model, and the current confirmation policy. Read this before choosing a model. smart: explicit instructions proceed directly, while ambiguous proactive/costly/unusual requests may warrant a question; always: ask before every generation; never: do not add confirmation. The policy is guidance, not a hard-coded popup.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: openObject, render: (_args, value) => text(value) },
      async execute(args) {
        argsObject(args)
        const state = store.getState()
        const enabledProviders = new Map(state.settings.providers.filter(provider => provider.enabled).map(provider => [provider.id, provider]))
        const models = state.settings.models
          .filter(model => model.enabled && enabledProviders.has(model.providerId))
          .map(model => ({ ...model, provider: enabledProviders.get(model.providerId) }))
        return canonical({
          autonomy: state.settings.autonomy,
          confirmation: confirmation(state.settings.autonomy),
          ...state.settings.defaultModelId ? { defaultModelId: state.settings.defaultModelId } : {},
          models,
        })
      },
    },
    {
      name: 'image_studio_session_images',
      description: 'List image blocks available in the current DSH session surface, with exact messageId and attachmentId for image_studio_generate references. latest marks only the most recent role=user, source.kind=user message containing images; message references may target any surface role, including tool results.',
      parameters: {
        type: 'object',
        properties: { messageId: { type: 'string', description: 'Optional exact message id filter.' } },
        additionalProperties: false,
      },
      output: { schema: imagesOutput, render: (_args, value) => text(value) },
      async execute(args, exec) {
        const argsValue = argsObject(args, ['messageId'])
        if (argsValue.messageId !== undefined) invariant(typeof argsValue.messageId === 'string' && argsValue.messageId.length > 0, 'INVALID_ARGS', 'messageId must be non-empty.')
        const session = exec.agent?.session
        invariant(session, 'SESSION_UNAVAILABLE', 'This tool requires an active DSH agent session.', 409)
        const entries = await deriveSessionImages(session)
        const images = entries.map(entry => entry.info).filter(image => !argsValue.messageId || image.messageId === argsValue.messageId)
        return { images }
      },
    },
    {
      name: 'image_studio_generate',
      description: 'Generate image(s) with an enabled catalog model and save them to the shared gallery and DSH attachments. First inspect image_studio_catalog for dynamic params and confirmation policy. smart: follow explicit instructions directly; ask only when proactive intent is ambiguous or cost/quantity is unusual; neither ask every time nor never ask. always: obtain user confirmation before this call; never: proceed without an added confirmation. References support latest (genuine latest user-authored image message), message (exact messageId on any role, optional exact attachmentId), and gallery ids. Upload is intentionally unavailable to AI.',
      parameters: {
        type: 'object',
        properties: {
          modelId: { type: 'string', description: 'Enabled catalog model id; omit to use the default.' },
          prompt: { type: 'string', description: 'Non-empty image prompt.' },
          params: { type: 'object', additionalProperties: true, description: 'Dynamic values keyed by the selected model fields.' },
          confirmationToken: {
            type: 'string',
            description: 'Only when the catalog reports autonomy "always": the one-time token returned by the previous refused call. Omit it to receive the confirmation challenge; the retry must repeat identical arguments.',
          },
          references: {
            type: 'array',
            items: {
              oneOf: [
                {
                  type: 'object', properties: { type: { type: 'string', const: 'latest' }, role: { type: 'string' } },
                  required: ['type'], additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: { type: { type: 'string', const: 'message' }, messageId: { type: 'string' }, attachmentId: { type: 'string' }, role: { type: 'string' } },
                  required: ['type', 'messageId'], additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: { type: { type: 'string', const: 'gallery' }, id: { type: 'string' }, role: { type: 'string' } },
                  required: ['type', 'id'], additionalProperties: false,
                },
              ],
            },
          },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: {
        schema: generateOutputSchema,
        render: (_args, value: GenerationResult) => {
          const content: Array<Record<string, unknown>> = [{
            type: 'text',
            text: `Generated ${value.images.length} image(s) with ${value.modelName} (${value.providerName}). Gallery ids: ${value.images.map(image => image.record.id).join(', ')}`,
          }]
          for (const image of value.images) {
            if (image.attachment) content.push({ type: 'image', attachment: image.attachment })
          }
          return content
        },
        presentationMeta: (_args, value: GenerationResult) => presentation(value),
      },
      timeoutMs: 600_000,
      async execute(args, exec: ToolExecution) {
        const value = argsObject(args, ['modelId', 'prompt', 'params', 'references', 'confirmationToken'])
        const request = normalizeGenerateRequest({ ...value, source: 'chat' }, 'chat')
        request.sessionId = exec.agent?.session?.id ?? exec.agent?.id
        const result = await generator.generate(request as GenerateRequest, { session: exec.agent?.session, signal: exec.signal })
        return canonical(result)
      },
    },
    {
      name: 'image_studio_gallery',
      description: 'Search the persistent Image Studio gallery and return reusable gallery ids, media URLs, prompts, models, and image metadata. This reads only the unified gallery; it does not accept filesystem paths.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional case-insensitive prompt/model/provider/filename search.' },
          modelId: { type: 'string' },
          source: { type: 'string', enum: ['chat', 'studio', 'import'] },
          limit: { type: 'integer', description: 'Maximum results, from 1 to 100 (default 50).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object', properties: { images: { type: 'array', items: openObject }, total: { type: 'integer' } },
          required: ['images', 'total'], additionalProperties: false,
        },
        render: (_args, value) => text(isRecord(value) && Array.isArray(value.images) ? galleryLines(value.images as GalleryImage[]) : value),
      },
      async execute(args) {
        const value = argsObject(args, ['query', 'modelId', 'source', 'limit'])
        if (value.query !== undefined) invariant(typeof value.query === 'string' && value.query.length <= 1000, 'INVALID_ARGS', 'query must be a string of at most 1000 characters.')
        if (value.modelId !== undefined) invariant(typeof value.modelId === 'string' && value.modelId.length > 0, 'INVALID_ARGS', 'modelId must be non-empty.')
        if (value.source !== undefined) invariant(['chat', 'studio', 'import'].includes(String(value.source)), 'INVALID_ARGS', 'Invalid gallery source.')
        if (value.limit !== undefined) invariant(Number.isSafeInteger(value.limit) && (value.limit as number) >= 1 && (value.limit as number) <= 100,
          'INVALID_ARGS', 'limit must be an integer from 1 to 100.')
        const page = store.queryGallery({
          query: value.query as string | undefined,
          modelId: value.modelId as string | undefined,
          source: value.source as GalleryImage['source'] | undefined,
          limit: (value.limit as number | undefined) ?? 50,
        })
        // `total` counts every match, not just this page, so the model knows it was truncated.
        return { images: page.images, total: page.total }
      },
    },
  ]
}

export function registerTools(ctx: HostContext, store: Store, generator: ImageGenerator): () => void {
  const disposers = createTools(store, generator).map(tool => ctx.tools.register(tool))
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch { /* DSH fiber disposal may already have run it. */ }
    }
  }
}

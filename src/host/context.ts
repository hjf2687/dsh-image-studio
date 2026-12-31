import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ImageAttachmentRef } from '../shared/types.ts'

export interface StoredImage {
  ref: ImageAttachmentRef
  data: Uint8Array
}

export interface AttachmentService {
  saveImage(input: { data: Uint8Array; mediaType: ImageAttachmentRef['mediaType']; name?: string }): Promise<ImageAttachmentRef>
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImage>
}

export interface DerivedMessage {
  id?: string
  role?: string
  content?: unknown
  [key: string]: unknown
}

export interface SessionHandle {
  id?: string
  deriveMessages(): DerivedMessage[] | Promise<DerivedMessage[]>
}

export interface ToolExecution {
  signal: AbortSignal
  agent?: {
    id?: string
    session?: SessionHandle
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: any): Array<Record<string, unknown>>
    presentationMeta?(args: unknown, value: any): unknown
  }
  execute(args: unknown, exec: ToolExecution): Promise<unknown>
  timeoutMs?: number
}

export interface WebRoute {
  kind: 'exact' | 'prefix'
  path: string
  /** DSH 0.3 passes the admitted Peer as the third argument (absent for anonymous routes). */
  handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): void | Promise<void>
}

/** Request facts DSH Connection uses to apply its Host/Origin and browser-session checks. */
export interface ConnectionTrustRequest {
  headers: IncomingMessage['headers']
}

/** Rejection status DSH Connection returns before a route may run, or undefined when admitted. */
export type ConnectionRequestRejection = 401 | 403 | undefined

/**
 * DSH's Connection service, read through an optional capability: a Host without it
 * keeps the previous unauthenticated behavior rather than failing to load.
 *
 * DSH 0.3 renamed the fence: routes registered through `webServer.register` are now
 * authenticated by the Host itself (the default policy is `required`) and the handler
 * receives the admitted Peer as its third argument, so this plugin no longer gates the
 * route by hand there. Older Hosts instead exposed `requestRejection()` for a plugin to
 * check a bare anonymous route. Both shapes are accepted so one build runs on either Host.
 */
export interface ConnectionService {
  /** Legacy Host gate (DSH before 0.3): a rejection status, or undefined when admitted. */
  requestRejection?(request: ConnectionTrustRequest): ConnectionRequestRejection
  /** Newer Host admission, present for completeness; DSH performs the check itself. */
  admit?(request: ConnectionTrustRequest): { peer?: unknown } | { rejection: 401 | 403 | 503 }
}

/**
 * Reads a service at request time instead of activation time.
 *
 * DSH activates plugins concurrently, and Connection's own `apply()` awaits a
 * credential read before it provides `connection`. A plugin that resolved the
 * service once during its own activation therefore raced it and could latch
 * `undefined` on a cold start, serving 503 until the plugin was reloaded by hand.
 */
export type ConnectionResolver = () => ConnectionService | undefined

/** Intentionally local: no runtime dependency on DSH packages is required. */
export interface HostContext {
  tools: {
    register(definition: ToolDefinition): () => void
  }
  webServer: {
    register(route: WebRoute): () => void
  }
  attachments: AttachmentService
  connection?: ConnectionService
}

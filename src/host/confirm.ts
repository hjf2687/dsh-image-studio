import { createHash, randomBytes } from 'node:crypto'
import { StudioError } from './errors.ts'
import type { GenerateRequest, ParameterValue, ReferenceInput, ResolvedReference } from '../shared/types.ts'

/** How long an issued confirmation token stays usable. */
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000
/** Upper bound on outstanding tokens, so a chatty agent cannot grow the map without limit. */
const MAX_PENDING = 128

interface PendingConfirmation {
  fingerprint: string
  sessionId?: string
  expiresAt: number
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, canonicalValue(record[key])]))
  }
  return value
}

function referenceKey(reference: ReferenceInput): Record<string, unknown> {
  const base: Record<string, unknown> = { type: reference.type }
  if (reference.role !== undefined) base.role = reference.role
  if (reference.type === 'message') {
    base.messageId = reference.messageId
    if (reference.attachmentId !== undefined) base.attachmentId = reference.attachmentId
  }
  if (reference.type === 'gallery') base.id = reference.id
  if (reference.type === 'upload') {
    base.name = reference.name
    base.mediaType = reference.mediaType
    // Bind the bytes, not just their length: equal-length replacements are different images.
    base.sha256 = createHash('sha256').update(reference.data).digest('hex')
  }
  return base
}

/** Stable identity of the attachments actually selected, after expanding dynamic refs. */
export function resolvedReferenceFingerprint(references: ResolvedReference[]): string {
  return JSON.stringify(references.map(reference => ({
    label: reference.label,
    mediaType: reference.mediaType,
    role: reference.role ?? null,
    sha256: createHash('sha256').update(reference.data).digest('hex'),
  })))
}

/** Facts about the configuration a request resolves to, not just what the caller sent. */
export interface FingerprintContext {
  /** The model actually selected after applying the default-model fallback. */
  modelId: string
  providerId: string
  /** Parameters after defaults are applied and validation normalized them. */
  params: Record<string, ParameterValue>
  /** `Store.getSettingsRevision()` at resolution time. */
  configVersion: number
  /** Actual attachment bytes selected for this request, including dynamic latest/message refs. */
  resolvedReferences?: ResolvedReference[]
}

/**
 * Exact-argument fingerprint. A confirmation covers the request the user was shown:
 * any change to model, prompt, parameters, or references produces a different value,
 * so a token cannot be widened into a different, unseen generation.
 *
 * The fingerprint is built from the *resolved* request, not the raw one: a request that
 * omits `modelId` uses the default model, so switching the default (or editing any other
 * configuration) must invalidate a token issued before the switch. `context` supplies the
 * resolved model/provider, the fully validated parameters, and the config version.
 */
export function requestFingerprint(request: GenerateRequest, context?: FingerprintContext): string {
  const params: Record<string, ParameterValue> = context?.params ?? request.params ?? {}
  return JSON.stringify(canonicalValue({
    modelId: context?.modelId ?? request.modelId ?? null,
    prompt: request.prompt,
    params,
    references: (request.references ?? []).map(referenceKey),
    ...context
      ? {
          providerId: context.providerId,
          configVersion: context.configVersion,
          resolvedReferences: resolvedReferenceFingerprint(context.resolvedReferences ?? []),
        }
      : {},
  }))
}

/**
 * One-time confirmation tokens for the `always` autonomy policy.
 *
 * The first call answers with a token and never reaches a provider. A later call
 * that repeats the identical request is admitted exactly once; the token is then
 * spent, so a retry loop cannot keep generating from one approval.
 */
export class ConfirmationLedger {
  private readonly pending = new Map<string, PendingConfirmation>()
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  private prune(now: number): void {
    for (const [token, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(token)
    }
    while (this.pending.size > MAX_PENDING) {
      const oldest = this.pending.keys().next()
      if (oldest.done === true) break
      this.pending.delete(oldest.value)
    }
  }

  /** Mint a token for a request that is waiting for explicit user confirmation. */
  issue(input: { fingerprint: string, sessionId?: string }): { token: string, expiresAt: number } {
    const now = this.now()
    this.prune(now)
    const token = randomBytes(24).toString('base64url')
    const expiresAt = now + CONFIRMATION_TTL_MS
    this.pending.set(token, {
      fingerprint: input.fingerprint,
      ...input.sessionId !== undefined ? { sessionId: input.sessionId } : {},
      expiresAt,
    })
    return { token, expiresAt }
  }

  /** Spend a token, requiring the same arguments and the same session it was issued for. */
  consume(input: { token: string, fingerprint: string, sessionId?: string }): void {
    const entry = this.pending.get(input.token)
    if (entry === undefined) {
      throw new StudioError('CONFIRMATION_REQUIRED',
        'This confirmation token is unknown or was already used. Ask the user again before generating.', 409)
    }
    if (entry.expiresAt <= this.now()) {
      this.pending.delete(input.token)
      throw new StudioError('CONFIRMATION_EXPIRED',
        'The confirmation token expired before the user answered. Ask the user again.', 409)
    }
    // A token is single-use regardless of the outcome: comparing before deleting, then
    // deleting on mismatch, stops a probing loop from reusing one mangled token.
    this.pending.delete(input.token)
    if (entry.sessionId !== input.sessionId) {
      throw new StudioError('CONFIRMATION_MISMATCH',
        'The confirmation token was issued for a different session.', 409)
    }
    if (entry.fingerprint !== input.fingerprint) {
      throw new StudioError('CONFIRMATION_MISMATCH',
        'The confirmed request differs from the one shown to the user, so a new confirmation is required.', 409)
    }
  }
}

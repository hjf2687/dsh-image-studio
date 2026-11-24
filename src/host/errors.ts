export class StudioError extends Error {
  override readonly name = 'ImageStudioError'
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.status = status
  }
}

export function invariant(condition: unknown, code: string, message: string, status = 400): asserts condition {
  if (!condition) throw new StudioError(code, message, status)
}

export interface PublicError {
  code: string
  message: string
  status: number
}

/** Only errors created at a public boundary are allowed to carry detail. */
export function publicError(error: unknown): PublicError {
  if (error instanceof StudioError) {
    return { code: error.code, message: error.message, status: error.status }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return { code: 'ABORTED', message: 'The operation was cancelled.', status: 499 }
  }
  return { code: 'INTERNAL_ERROR', message: 'Image Studio could not complete the operation.', status: 500 }
}

/**
 * Provider bodies are optional diagnostics, never a trusted source of safe text.
 * Remove credentials, authorization values and credential-shaped JSON before use.
 */
export function sanitizeDiagnostic(input: string, secrets: Iterable<string> = []): string {
  let text = input.slice(0, 1000)
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]')
  }
  return text
    .replace(/(authorization\s*[:=]\s*)([^\s,;]+)/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|token|secret)\s*["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
}

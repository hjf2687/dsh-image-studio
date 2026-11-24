import { invariant, StudioError } from './errors.ts'
import { isRecord } from './validation.ts'

export interface TemplateVariables {
  model: string
  prompt: string
  reference?: unknown
  references?: unknown[]
  params: Record<string, string | number | boolean>
  jobId?: string | number
}

const tokenPattern = /\{\{\s*([^{}]+?)\s*\}\}/g

function variable(token: string, variables: TemplateVariables): unknown {
  if (token === 'model' || token === 'prompt' || token === 'reference' || token === 'references' || token === 'jobId') {
    return variables[token]
  }
  if (token.startsWith('param:')) return variables.params[token.slice(6)]
  throw new StudioError('INVALID_TEMPLATE', `Unknown template variable: ${token}.`, 500)
}

function textValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

export function renderTemplateString(input: string, variables: TemplateVariables): unknown {
  const trimmed = input.trim()
  const exact = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(trimmed)
  if (exact) return variable(exact[1]!, variables)
  return input.replace(tokenPattern, (_match, token: string) => textValue(variable(token.trim(), variables)))
}

/** Undefined full-value variables remove their containing object property. */
export function renderTemplate(input: unknown, variables: TemplateVariables): unknown {
  if (typeof input === 'string') return renderTemplateString(input, variables)
  if (input === null || typeof input === 'number' || typeof input === 'boolean') return input
  if (Array.isArray(input)) return input.map(item => {
    const rendered = renderTemplate(item, variables)
    return rendered === undefined ? null : rendered
  })
  if (isRecord(input)) {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input)) {
      const rendered = renderTemplate(value, variables)
      if (rendered !== undefined) result[key] = rendered
    }
    return result
  }
  throw new StudioError('INVALID_TEMPLATE', 'HTTP template contains a non-JSON value.', 500)
}

export function flattenQuery(value: Record<string, unknown>, prefix = '', target: URLSearchParams = new URLSearchParams()): URLSearchParams {
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue
    const path = prefix ? `${prefix}.${key}` : key
    if (Array.isArray(item)) {
      for (const entry of item) {
        if (entry !== undefined) target.append(path, isRecord(entry) || Array.isArray(entry) ? JSON.stringify(entry) : String(entry))
      }
    } else if (isRecord(item)) {
      flattenQuery(item, path, target)
    } else {
      target.append(path, String(item))
    }
  }
  return target
}

/** Extract Markdown image targets first, then conservatively accept plain HTTP(S) URLs. */
export function extractMarkdownImageUrls(markdown: string): string[] {
  const urls: string[] = []
  const add = (value: string | undefined) => {
    if (!value) return
    const cleaned = value.trim().replace(/^<|>$/g, '').replace(/[)\],.;!?]+$/g, '')
    if (/^https?:\/\//i.test(cleaned) || /^data:image\//i.test(cleaned)) urls.push(cleaned)
  }
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)) add(match[1] ?? match[2])
  if (urls.length === 0) {
    for (const match of markdown.matchAll(/https?:\/\/[^\s<>"'`]+/g)) add(match[0])
  }
  return [...new Set(urls)].slice(0, 16)
}

export function asResponseText(value: unknown): string {
  if (typeof value === 'string') return value
  invariant(value !== undefined, 'INVALID_PROVIDER_RESPONSE', 'Configured Markdown response path did not contain text.', 422)
  return JSON.stringify(value)
}

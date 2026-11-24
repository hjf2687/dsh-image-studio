import path from 'node:path'
import { realpath } from 'node:fs/promises'
import { invariant } from './errors.ts'

const unsafePathSegments = new Set(['__proto__', 'prototype', 'constructor'])

export function dataPathSegments(value: string): string[] {
  invariant(typeof value === 'string' && value.trim().length > 0, 'INVALID_PATH', 'A non-empty data path is required.')
  const normalized = value.startsWith('$.') ? value.slice(2) : value
  const segments = normalized.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  invariant(segments.length > 0 && segments.every(part => !unsafePathSegments.has(part)), 'INVALID_PATH', 'The data path is unsafe.')
  return segments
}

export function getDataPath(root: unknown, path: string): unknown {
  let value = root
  for (const segment of dataPathSegments(path)) {
    if (value === null || typeof value !== 'object') return undefined
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(segment)) return undefined
      value = value[Number(segment)]
    } else {
      if (!Object.hasOwn(value, segment)) return undefined
      value = (value as Record<string, unknown>)[segment]
    }
  }
  return value
}

export function setDataPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const segments = dataPathSegments(path)
  let target = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    const key = segments[index]!
    const existing = target[key]
    if (existing === undefined || existing === null) {
      target[key] = /^\d+$/.test(segments[index + 1]!) ? [] : {}
    } else if (typeof existing !== 'object' || Array.isArray(existing)) {
      if (typeof existing !== 'object') throw new TypeError(`Cannot assign nested field ${path}.`)
    }
    target = target[key] as Record<string, unknown>
  }
  target[segments.at(-1)!] = value
}

export function safeFileName(fileName: unknown): asserts fileName is string {
  invariant(typeof fileName === 'string' && fileName.length > 0 && fileName.length <= 255, 'INVALID_FILE_NAME', 'Invalid image filename.')
  invariant(fileName !== '.' && fileName !== '..' && !/[/\\:\u0000-\u001f]/.test(fileName) && !/[. ]$/.test(fileName),
    'INVALID_FILE_NAME', 'Image filename must be one safe direct child name.', 403)
}

export function directChild(directory: string, fileName: string): string {
  safeFileName(fileName)
  const base = path.resolve(directory)
  const candidate = path.resolve(base, fileName)
  const relative = path.relative(base, candidate)
  invariant(relative === fileName && path.dirname(candidate) === base, 'PATH_TRAVERSAL', 'Image path is outside the gallery directory.', 403)
  return candidate
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** Reject symlinks as well as lexical traversal for gallery media. */
export async function verifiedDirectChild(directory: string, fileName: string): Promise<string> {
  const candidate = directChild(directory, fileName)
  const [realDirectory, realCandidate] = await Promise.all([realpath(directory), realpath(candidate)])
  invariant(samePath(realDirectory, path.resolve(directory)) && samePath(realCandidate, candidate),
    'PATH_TRAVERSAL', 'Only direct, non-symlink gallery files are accessible.', 403)
  return candidate
}

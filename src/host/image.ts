import { Buffer } from 'node:buffer'
import { StudioError, invariant } from './errors.ts'
import type { GalleryImage } from '../shared/types.ts'

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024
export const MAX_IMAGES_PER_RESPONSE = 16

export type ImageMediaType = GalleryImage['mediaType']

export interface ImageInfo {
  mediaType: ImageMediaType
  width: number
  height: number
  extension: 'png' | 'jpg' | 'webp' | 'gif'
}

function positiveDimension(value: number, label: string): number {
  invariant(Number.isInteger(value) && value > 0 && value <= 1_000_000, 'INVALID_IMAGE', `Invalid image ${label}.`, 422)
  return value
}

function jpegDimensions(data: Uint8Array): { width: number; height: number } {
  let offset = 2
  while (offset + 3 < data.length) {
    if (data[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (data[offset] === 0xff) offset += 1
    const marker = data[offset++]
    if (marker === undefined || marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    invariant(offset + 1 < data.length, 'INVALID_IMAGE', 'The JPEG metadata is truncated.', 422)
    const length = (data[offset]! << 8) | data[offset + 1]!
    invariant(length >= 2 && offset + length <= data.length, 'INVALID_IMAGE', 'The JPEG metadata is invalid.', 422)
    const isFrame = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    if (isFrame) {
      invariant(length >= 7, 'INVALID_IMAGE', 'The JPEG frame is truncated.', 422)
      return {
        height: positiveDimension((data[offset + 3]! << 8) | data[offset + 4]!, 'height'),
        width: positiveDimension((data[offset + 5]! << 8) | data[offset + 6]!, 'width'),
      }
    }
    offset += length
  }
  throw new StudioError('INVALID_IMAGE', 'The JPEG dimensions could not be read.', 422)
}

function webpDimensions(data: Uint8Array): { width: number; height: number } {
  let offset = 12
  while (offset + 8 <= data.length) {
    const tag = Buffer.from(data.subarray(offset, offset + 4)).toString('ascii')
    const length = Buffer.from(data.subarray(offset + 4, offset + 8)).readUInt32LE(0)
    const start = offset + 8
    invariant(start + length <= data.length, 'INVALID_IMAGE', 'The WebP chunk is truncated.', 422)
    if (tag === 'VP8X') {
      invariant(length >= 10, 'INVALID_IMAGE', 'The WebP canvas is truncated.', 422)
      return {
        width: positiveDimension(1 + data[start + 4]! + (data[start + 5]! << 8) + (data[start + 6]! << 16), 'width'),
        height: positiveDimension(1 + data[start + 7]! + (data[start + 8]! << 8) + (data[start + 9]! << 16), 'height'),
      }
    }
    if (tag === 'VP8L') {
      invariant(length >= 5 && data[start] === 0x2f, 'INVALID_IMAGE', 'The WebP lossless header is invalid.', 422)
      const bits = (data[start + 1]! | (data[start + 2]! << 8) | (data[start + 3]! << 16) | (data[start + 4]! << 24)) >>> 0
      return {
        width: positiveDimension((bits & 0x3fff) + 1, 'width'),
        height: positiveDimension(((bits >>> 14) & 0x3fff) + 1, 'height'),
      }
    }
    if (tag === 'VP8 ') {
      invariant(length >= 10 && data[start + 3] === 0x9d && data[start + 4] === 0x01 && data[start + 5] === 0x2a,
        'INVALID_IMAGE', 'The WebP lossy header is invalid.', 422)
      return {
        width: positiveDimension((data[start + 6]! | (data[start + 7]! << 8)) & 0x3fff, 'width'),
        height: positiveDimension((data[start + 8]! | (data[start + 9]! << 8)) & 0x3fff, 'height'),
      }
    }
    offset = start + length + (length % 2)
  }
  throw new StudioError('INVALID_IMAGE', 'The WebP dimensions could not be read.', 422)
}

/** Detects bytes, not filenames or server-provided MIME claims. */
export function detectImage(value: Uint8Array, maxBytes = MAX_IMAGE_BYTES): ImageInfo {
  invariant(value.byteLength > 0, 'INVALID_IMAGE', 'The image is empty.', 422)
  invariant(value.byteLength <= maxBytes, 'IMAGE_TOO_LARGE', `Image exceeds the ${maxBytes}-byte limit.`, 413)
  const data = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && data.subarray(12, 16).toString('ascii') === 'IHDR') {
    return {
      mediaType: 'image/png', extension: 'png',
      width: positiveDimension(data.readUInt32BE(16), 'width'),
      height: positiveDimension(data.readUInt32BE(20), 'height'),
    }
  }
  if (data.length >= 10 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { mediaType: 'image/jpeg', extension: 'jpg', ...jpegDimensions(data) }
  }
  if (data.length >= 10 && (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return {
      mediaType: 'image/gif', extension: 'gif',
      width: positiveDimension(data.readUInt16LE(6), 'width'),
      height: positiveDimension(data.readUInt16LE(8), 'height'),
    }
  }
  if (data.length >= 30 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mediaType: 'image/webp', extension: 'webp', ...webpDimensions(data) }
  }
  throw new StudioError('INVALID_IMAGE', 'The response is not a supported PNG, JPEG, WebP, or GIF image.', 422)
}

export function decodeBase64(input: string, maxBytes = MAX_IMAGE_BYTES): Uint8Array {
  invariant(typeof input === 'string' && input.length > 0, 'INVALID_BASE64', 'Image Base64 data is required.', 422)
  const compact = input.replace(/\s+/g, '')
  invariant(/^[A-Za-z0-9+/]*={0,2}$/.test(compact) && compact.length % 4 === 0,
    'INVALID_BASE64', 'Image Base64 data is malformed.', 422)
  invariant(compact.length <= Math.ceil(maxBytes / 3) * 4 + 4, 'IMAGE_TOO_LARGE', 'Encoded image exceeds the byte limit.', 413)
  const data = Buffer.from(compact, 'base64')
  invariant(data.byteLength <= maxBytes, 'IMAGE_TOO_LARGE', 'Decoded image exceeds the byte limit.', 413)
  invariant(data.toString('base64').replace(/=+$/, '') === compact.replace(/=+$/, ''),
    'INVALID_BASE64', 'Image Base64 data is not canonical.', 422)
  return data
}

export function decodeDataUrl(input: string, maxBytes = MAX_IMAGE_BYTES): { data: Uint8Array; declaredType?: string } {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(input)
  invariant(match && match[2], 'INVALID_DATA_URL', 'Only Base64 image Data URLs are supported.', 422)
  return { data: decodeBase64(match[3], maxBytes), declaredType: match[1]?.toLowerCase() }
}

export function decodeImageString(input: string, maxBytes = MAX_IMAGE_BYTES): Uint8Array {
  return input.startsWith('data:') ? decodeDataUrl(input, maxBytes).data : decodeBase64(input, maxBytes)
}

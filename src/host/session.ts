import type { AttachmentService, SessionHandle } from './context.ts'
import type { ImageAttachmentRef, SessionImageInfo } from '../shared/types.ts'
import { invariant } from './errors.ts'
import { isRecord } from './validation.ts'

export interface SessionImageEntry {
  info: SessionImageInfo
  attachment: ImageAttachmentRef
  userAuthored: boolean
}

function attachmentRef(input: unknown): ImageAttachmentRef | undefined {
  if (!isRecord(input)) return undefined
  if (typeof input.attachmentId !== 'string' || !input.attachmentId
    || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(input.mediaType))
    || !Number.isSafeInteger(input.bytes) || (input.bytes as number) <= 0
    || !Number.isInteger(input.width) || (input.width as number) <= 0
    || !Number.isInteger(input.height) || (input.height as number) <= 0) return undefined
  return {
    attachmentId: input.attachmentId,
    mediaType: input.mediaType as ImageAttachmentRef['mediaType'],
    bytes: input.bytes as number,
    width: input.width as number,
    height: input.height as number,
    ...typeof input.name === 'string' ? { name: input.name } : {},
  }
}

/** Message lookup accepts any surface role; latest separately requires a genuine user-authored message. */
export async function deriveSessionImages(session: SessionHandle): Promise<SessionImageEntry[]> {
  invariant(typeof session.deriveMessages === 'function', 'SESSION_UNAVAILABLE', 'The current session cannot derive messages.', 409)
  const messages = await session.deriveMessages()
  invariant(Array.isArray(messages), 'SESSION_UNAVAILABLE', 'Session message history is invalid.', 409)
  const entries: SessionImageEntry[] = []
  for (const message of messages) {
    if (!isRecord(message) || typeof message.id !== 'string' || !message.id || !Array.isArray(message.content)) continue
    const userAuthored = message.role === 'user' && isRecord(message.source) && message.source.kind === 'user'
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== 'image') continue
      const attachment = attachmentRef(block.attachment)
      if (!attachment) continue
      entries.push({
        attachment,
        userAuthored,
        info: {
          messageId: message.id,
          attachmentId: attachment.attachmentId,
          mediaType: attachment.mediaType,
          width: attachment.width,
          height: attachment.height,
          bytes: attachment.bytes,
          ...attachment.name ? { name: attachment.name } : {},
          latest: false,
        },
      })
    }
  }
  const latestMessageId = entries.filter(entry => entry.userAuthored).at(-1)?.info.messageId
  for (const entry of entries) entry.info.latest = entry.userAuthored && entry.info.messageId === latestMessageId
  return entries
}

export async function readSessionImages(
  session: SessionHandle,
  attachments: AttachmentService,
  reference: { type: 'latest' } | { type: 'message'; messageId: string; attachmentId?: string },
  signal?: AbortSignal,
): Promise<Array<{ entry: SessionImageEntry; data: Uint8Array }>> {
  const entries = await deriveSessionImages(session)
  const selected = reference.type === 'latest'
    ? entries.filter(entry => entry.info.latest)
    : entries.filter(entry => entry.info.messageId === reference.messageId
      && (!reference.attachmentId || entry.info.attachmentId === reference.attachmentId))
  invariant(selected.length > 0, 'SESSION_IMAGE_NOT_FOUND', reference.type === 'latest'
    ? 'No user-message image is available in this session.'
    : 'No image exactly matches the requested messageId and attachmentId.', 404)
  const result: Array<{ entry: SessionImageEntry; data: Uint8Array }> = []
  for (const entry of selected) {
    signal?.throwIfAborted()
    const stored = await attachments.readImage(entry.attachment, signal)
    result.push({ entry, data: stored.data })
  }
  return result
}

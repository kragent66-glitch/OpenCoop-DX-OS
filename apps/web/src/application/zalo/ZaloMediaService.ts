// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ZaloInboundRepository } from '@/domain/zalo/ports/ZaloInboundRepository'

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const JPEG_MAGIC = [0xff, 0xd8, 0xff]
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]
const startsWith = (bytes: Buffer, magic: number[]) => magic.every((byte, i) => bytes[i] === byte)

export type MediaOutcome = { status: 'done' | 'failed'; reason?: 'too_large' | 'download_failed' | 'bad_type' } | { status: 'not_leased' }

/** The seam Task 6b fills: a stored image of a linked sender goes to the plugin intake as evidence. */
export interface ZaloPhotoSink {
  onPhoto(zaloUserId: string, msgId: string, photo: { bytes: Buffer; mimeType: 'image/jpeg' | 'image/png' }): Promise<void>
}
export const noZaloPhotoSink: ZaloPhotoSink = { onPhoto: async () => undefined }

/** Closes a leased download: checks the bytes (JPEG or PNG, at most 5 MB) and marks the row done or failed. */
export class ZaloMediaService {
  constructor(private readonly repo: ZaloInboundRepository, private readonly sink: ZaloPhotoSink = noZaloPhotoSink) {}

  async accept(
    msgId: string,
    photo: { mime_type: string; data_base64: string } | undefined,
    photoError: 'too_large' | 'download_failed' | 'bad_type' | undefined
  ): Promise<MediaOutcome> {
    let reason = photoError
    let bytes: Buffer | null = null
    if (!reason && photo) {
      bytes = Buffer.from(photo.data_base64, 'base64')
      if (bytes.length > PHOTO_MAX_BYTES) reason = 'too_large'
      else if (!startsWith(bytes, JPEG_MAGIC) && !startsWith(bytes, PNG_MAGIC)) reason = 'bad_type'
    }
    const finished = await this.repo.finishMedia(msgId, reason || !bytes ? 'failed' : 'done')
    if (!finished) return { status: 'not_leased' }
    if (reason || !bytes) return { status: 'failed', reason: reason ?? 'download_failed' }
    await this.sink.onPhoto(finished.zaloUserId, msgId, { bytes, mimeType: startsWith(bytes, PNG_MAGIC) ? 'image/png' : 'image/jpeg' })
    return { status: 'done' }
  }
}

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { zaloInboundRepository } from '@/application/zalo/zalo-services'
import { ZaloMediaService, type ZaloPhotoSink } from '@/application/zalo/ZaloMediaService'
import { requireZaloCaller } from '@/lib/api/internal-zalo-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

// The chat services import the Telegram ones: loaded on first use.
const lazyPhotoSink: ZaloPhotoSink = {
  onPhoto: async (zaloUserId, msgId, photo) => (await import('@/application/zalo/zalo-intake-services')).zaloPhotoSink().onPhoto(zaloUserId, msgId, photo),
}

// Contract: a photo is at most 5 MB, so its base64 form stays under 7 000 000 characters.
const bodySchema = z.object({
  msg_id: z.string().min(1).max(128),
  photo: z.object({ mime_type: z.enum(['image/jpeg', 'image/png']), data_base64: z.string().min(1).max(7_000_000) }).strict().optional(),
  photo_error: z.enum(['too_large', 'download_failed', 'bad_type']).optional(),
}).strict().refine((b) => Boolean(b.photo) !== Boolean(b.photo_error), { message: 'photo or photo_error, not both' })

/** The relay hands in the downloaded image (or why it could not). The bytes decide the type, not the relay's word. */
async function postZaloMedia(request: Request) {
  await requireZaloCaller(request)
  const body = bodySchema.parse(await request.json().catch(() => null))
  const outcome = await new ZaloMediaService(zaloInboundRepository(), lazyPhotoSink).accept(body.msg_id, body.photo, body.photo_error)
  if (outcome.status === 'not_leased') return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Ảnh này không đang chờ tải.' } }, { status: 404 })
  return NextResponse.json({ data: outcome })
}

export const POST = withErrorHandler(postZaloMedia)

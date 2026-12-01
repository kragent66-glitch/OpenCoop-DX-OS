// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { zaloCredentials, zaloWebhookService } from '@/application/zalo/zalo-services'
import { verifyAndParseZaloEvent } from '@/domain/zalo/webhook-signature'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const MAX_BODY_BYTES = 65_536

const refuse = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status })

/** The body as text, or null once it passes `max` bytes: a body with no Content-Length is never read past the cap. */
async function readCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    total += part.value.byteLength
    if (total > max) {
      await reader.cancel()
      return null
    }
    chunks.push(part.value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Zalo OA events. Public: the gateway rate-limits it and the signature is the only credential. The body is read raw because
 * the signature covers its exact bytes. Every accepted, duplicate or ignored event answers 200 `{}` so Zalo never retries it.
 */
async function postZaloWebhook(request: Request) {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) return refuse(413, 'PAYLOAD_TOO_LARGE', 'Nội dung quá lớn.')
  const rawBody = await readCapped(request, MAX_BODY_BYTES)
  if (rawBody === null) return refuse(413, 'PAYLOAD_TOO_LARGE', 'Nội dung quá lớn.')

  const config = await zaloCredentials().webhookConfig()
  const verdict = config
    ? verifyAndParseZaloEvent({ appId: config.appId, rawBody, headers: request.headers, secret: config.secret })
    : ({ status: 'not_verified' } as const)
  if (verdict.status === 'not_verified') return refuse(503, 'ZALO_INBOUND_NOT_VERIFIED', 'Chưa xác minh được chữ ký webhook của Zalo.')
  if (verdict.status === 'bad_signature') return refuse(401, 'UNAUTHORIZED', 'Chữ ký không hợp lệ.')
  if (verdict.event) {
    const result = await zaloWebhookService().handleEvent(verdict.event)
    if (result.outcome === 'stale_timestamp') return refuse(401, 'UNAUTHORIZED', 'Thời điểm sự kiện nằm ngoài khung cho phép.')
  }
  return NextResponse.json({})
}

export const POST = withErrorHandler(postZaloWebhook)

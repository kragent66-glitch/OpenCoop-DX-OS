// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ValidationError } from '@/domain/errors'
import { APP_EVENTS_PER_HOUR, CoreAppEventEmitter } from '@/infrastructure/apps/CoreAppEventEmitter'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

// The stored topic is `app.<id>.<topic>` and core.emit_event allows at most four segments, so the app's own part has one or two.
const TOPIC = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?$/
const MAX_PAYLOAD_BYTES = 4096

// Unknown keys are stripped (an htx_code in the body goes nowhere).
const bodySchema = z.object({
  topic: z.string().regex(TOPIC),
  subject: z.string().min(1).max(200).optional(),
  payload: z.record(z.unknown()).optional(),
})

const emitter = new CoreAppEventEmitter()

async function emit(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'events')
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'body')}'`)
  const { topic, subject, payload } = parsed.data
  if (payload !== undefined && Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) throw new ValidationError("Invalid field 'payload'")

  const stored = `app.${appId}.${topic}`
  const result = await emitter.emit(caller, { topic: stored, subject: subject ?? null, payload: payload ?? {} })
  if (result.limited) {
    return NextResponse.json(
      { error: { code: 'RATE_LIMITED', message: `At most ${APP_EVENTS_PER_HOUR} events an hour for one app and one cooperative` } },
      { status: 429 },
    )
  }
  return NextResponse.json({ id: result.id, topic: stored }, { status: 201 })
}

export const POST = withErrorHandler(emit)

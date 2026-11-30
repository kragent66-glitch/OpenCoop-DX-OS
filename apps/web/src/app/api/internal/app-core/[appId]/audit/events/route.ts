// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ValidationError } from '@/domain/errors'
import { PrismaAppAuditRepository } from '@/infrastructure/db/apps/PrismaAppAuditRepository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const MAX_DETAILS_BYTES = 8 * 1024
// Unknown keys are stripped: a body with its own htx_code never reaches the repository.
const bodySchema = z.object({
  op: z.string().regex(/^[A-Z][A-Z0-9_]{2,39}$/),
  subject: z.string().min(1).max(200),
  details: z.record(z.unknown()).default({}),
})

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
// An absent limit takes the default; a present one must be a whole number in 1..100 ('' and '1.5' are refused).
const querySchema = z.object({
  subject: z.string().min(1).max(200),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(MAX_LIMIT)).optional(),
})

const audit = new PrismaAppAuditRepository()

async function recordEvent(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'audit')
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) {
    const field = parsed.error.issues[0].path[0] ?? 'body'
    throw new ValidationError(`Invalid field '${String(field)}'`)
  }
  const body = parsed.data
  if (Buffer.byteLength(JSON.stringify(body.details), 'utf8') > MAX_DETAILS_BYTES) {
    throw new ValidationError('details must be at most 8 KB')
  }
  const receipt = await audit.record(caller, body)
  return NextResponse.json(
    { event_id: receipt.eventId, event_hash: receipt.eventHash, recorded_at: receipt.recordedAt.toISOString() },
    { status: 201 },
  )
}

async function listEvents(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'audit')
  const params = new URL(request.url).searchParams
  const parsed = querySchema.safeParse({ subject: params.get('subject') ?? undefined, limit: params.get('limit') ?? undefined })
  if (!parsed.success) {
    throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'query')}'`)
  }
  // The app and the cooperative are the context's; nothing in the request can widen them.
  const { events, chainIntact } = await audit.list(
    { appId: caller.appId, htxCode: caller.htxCode }, parsed.data.subject, parsed.data.limit ?? DEFAULT_LIMIT)
  return NextResponse.json({
    data: {
      events: events.map((e) => ({
        event_id: e.eventId, op: e.op, subject: e.subject, details: e.details, actor: e.actor,
        recorded_at: e.recordedAt.toISOString(), event_hash: e.eventHash, prev_hash: e.prevHash,
      })),
      chain_intact: chainIntact,
    },
  })
}

export const GET = withErrorHandler(listEvents)
export const POST = withErrorHandler(recordEvent)

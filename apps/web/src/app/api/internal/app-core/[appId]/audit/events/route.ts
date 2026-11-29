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

export const POST = withErrorHandler(recordEvent)

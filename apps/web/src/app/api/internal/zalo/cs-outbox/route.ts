// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { assistantRequests } from '@/application/telegram/telegram-services'
import { logger } from '@/lib/logger'
import { zaloCsOutbox } from '@/application/zalo/zalo-services'
import { requireZaloCaller } from '@/lib/api/internal-zalo-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const LEASE_SECONDS = 60
const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(20).catch(10) })

/** The relay leases due replies of the Zalo chat. */
async function getCsOutbox(request: Request) {
  await requireZaloCaller(request)
  // Zalo requests the assistant did not answer expire here too, so a deployment without Telegram still answers them.
  // Only the Zalo ones: the Telegram expiry (and its timeout reply with the menu) belongs to the Telegram outbox route.
  await assistantRequests().expire(new Date(), 'zalo').catch((err) => logger.error('Zalo: expiring assistant requests failed', { err }))
  const { limit } = querySchema.parse({ limit: new URL(request.url).searchParams.get('limit') ?? undefined })
  return NextResponse.json({ data: await zaloCsOutbox().lease(limit, LEASE_SECONDS) })
}

export const GET = withErrorHandler(getCsOutbox)

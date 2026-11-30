// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ackAgentEvents } from '@/infrastructure/db/outbox/agent-events'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const ackSchema = z.object({ last_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) })

async function postAgentEventsAck(request: Request) {
  const caller = await requireAgentCaller(request)
  const body = ackSchema.parse(await request.json().catch(() => null))
  return NextResponse.json({ data: { cursor: await ackAgentEvents(caller.htxCode, body.last_id) } })
}

export const POST = withErrorHandler(postAgentEventsAck)

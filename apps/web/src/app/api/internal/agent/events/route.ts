// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { readAgentEvents } from '@/infrastructure/db/outbox/agent-events'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

// The cooperative comes only from the verified token. `limit` is a plain integer 1..100 (default 50).
const querySchema = z.object({ limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(1).max(100)).optional() })

async function getAgentEvents(request: Request) {
  const caller = await requireAgentCaller(request)
  const { limit } = querySchema.parse({ limit: new URL(request.url).searchParams.get('limit') ?? undefined })
  return NextResponse.json({ data: await readAgentEvents(caller.htxCode, limit ?? 50) })
}

export const GET = withErrorHandler(getAgentEvents)

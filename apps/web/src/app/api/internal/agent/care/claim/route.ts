// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { careService } from '@/application/care/care-services'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const claimSchema = z.object({ limit: z.number().int().min(1).max(5).default(3) })

/** A13 claims the oldest pending customer care requests of its cooperative, each with the grounding queued with it. */
async function postCareClaim(request: Request) {
  const caller = await requireAgentCaller(request)
  const { limit } = claimSchema.parse((await request.json().catch(() => ({}))) ?? {})
  return NextResponse.json(await careService().claim(caller.htxCode, limit, new Date()))
}

export const POST = withErrorHandler(postCareClaim)

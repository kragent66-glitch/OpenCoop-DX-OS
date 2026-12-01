// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { careService } from '@/application/care/care-services'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** A13 could not answer a claimed request yet (the local model is busy): it goes back to `pending` for the next cycle. */
async function postCareRelease(request: Request, context: unknown) {
  const caller = await requireAgentCaller(request)
  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const requestId = z.string().uuid().safeParse((await params).id)
  const outcome = requestId.success ? await careService().release(caller.htxCode, requestId.data) : 'not_found'
  if (outcome !== 'ok') return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy yêu cầu' } }, { status: 404 })
  return NextResponse.json({ ok: true })
}

export const POST = withErrorHandler(postCareRelease)

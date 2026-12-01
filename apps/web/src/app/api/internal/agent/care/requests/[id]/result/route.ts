// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { careService } from '@/application/care/care-services'
import { ValidationError } from '@/domain/errors'
import { PrismaAgentRunRepository } from '@/infrastructure/db/agent/PrismaAgentRunRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const idSchema = z.string().uuid()
const resultSchema = z.object({ result: z.unknown(), run_id: z.string().uuid().nullable().optional() })
const notFound = () => NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy yêu cầu' } }, { status: 404 })

/** Records A13's reply for a claimed request: the guard runs here, then the reply is sent or the chat goes to a person. */
async function postCareResult(request: Request, context: unknown) {
  const caller = await requireAgentCaller(request)
  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const requestId = idSchema.safeParse((await params).id)
  if (!requestId.success) return notFound()

  const body = resultSchema.parse(await request.json().catch(() => null))
  if (body.run_id && !(await new PrismaAgentRunRepository().existsForHtx(caller.htxCode, body.run_id))) throw new ValidationError('INVALID_RUN_ID')

  const outcome = await careService().applyResult(caller.htxCode, requestId.data, body.result, new Date())
  if (outcome === 'not_found') return notFound()
  if (outcome === 'conflict') return NextResponse.json({ error: { code: 'CONFLICT', message: 'Yêu cầu không ở trạng thái đang xử lý' } }, { status: 409 })
  return NextResponse.json({ ok: true })
}

export const POST = withErrorHandler(postCareResult)

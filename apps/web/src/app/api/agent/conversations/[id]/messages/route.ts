// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { conversationService } from '@/application/care/care-services'
import { requireCareStaff, sessionIdOf } from '@/lib/api/care-staff'
import { ValidationError } from '@/domain/errors'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const bodySchema = z.object({ text: z.string().trim().min(1).max(1000) })

/** A staff reply, sent on the session's own channel; only while the session is handed off (else 409). */
async function postStaffMessage(request: Request, context: unknown) {
  const tenant = await requireCareStaff()
  const sessionId = await sessionIdOf(context)
  const body = bodySchema.safeParse(await request.json().catch(() => null))
  if (!body.success) throw new ValidationError('Nội dung trả lời phải có từ 1 đến 1000 ký tự.')
  await conversationService().reply(tenant.htxCode, sessionId, tenant.userId, body.data.text)
  return NextResponse.json({ data: { sent: true } }, { status: 201 })
}

export const POST = withErrorHandler(postStaffMessage)

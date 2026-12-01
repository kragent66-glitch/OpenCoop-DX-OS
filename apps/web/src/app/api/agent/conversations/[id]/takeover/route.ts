// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { conversationService } from '@/application/care/care-services'
import { sessionView } from '@/application/care/conversation-view'
import { requireCareStaff, sessionIdOf } from '@/lib/api/care-staff'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

async function post(_request: Request, context: unknown) {
  const tenant = await requireCareStaff()
  const session = await conversationService().takeOver(tenant.htxCode, await sessionIdOf(context), { id: tenant.userId, role: tenant.role })
  return NextResponse.json({ data: sessionView(session, tenant.userId) })
}

export const POST = withErrorHandler(post)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { conversationService } from '@/application/care/care-services'
import { messageView, sessionView } from '@/application/care/conversation-view'
import { requireCareStaff, sessionIdOf } from '@/lib/api/care-staff'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** One conversation: the session, its messages (oldest first, last 200), the four-part summary and A13's latest quick replies. */
async function getConversation(_request: Request, context: unknown) {
  const tenant = await requireCareStaff()
  const detail = await conversationService().detail(tenant.htxCode, await sessionIdOf(context))
  return NextResponse.json({
    data: {
      session: sessionView(detail.session, tenant.userId),
      messages: detail.messages.map(messageView),
      summary_parts: detail.summaryParts,
      quick_replies: detail.quickReplies,
    },
  })
}

export const GET = withErrorHandler(getConversation)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { conversationService } from '@/application/care/care-services'
import { listItemView } from '@/application/care/conversation-view'
import { CARE_WORKFLOW_KINDS } from '@/domain/agent/chat-session'
import { requireCareStaff } from '@/lib/api/care-staff'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const querySchema = z.object({
  kind: z.enum(CARE_WORKFLOW_KINDS).optional(),
  status: z.enum(['open', 'handed_off', 'closed']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
})

/** Customer conversations (sales and cs sessions) of the caller's cooperative, newest first, 20 a page. */
async function listConversations(request: Request) {
  const tenant = await requireCareStaff()
  const params = Object.fromEntries(new URL(request.url).searchParams)
  const query = querySchema.parse({ kind: params.kind || undefined, status: params.status || undefined, page: params.page || undefined })
  const { items, total } = await conversationService().list(tenant.htxCode, { workflowKind: query.kind, status: query.status }, query.page)
  return NextResponse.json({ data: { items: items.map((s) => listItemView(s, tenant.userId)), total, page: query.page, page_size: 20 } })
}

export const GET = withErrorHandler(listConversations)

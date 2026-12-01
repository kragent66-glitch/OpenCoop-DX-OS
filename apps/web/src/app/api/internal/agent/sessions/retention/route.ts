// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const CARE_REQUEST_RETENTION_DAYS = 7

/** The daily retention of the agent: raw chat messages of this cooperative older than 90 days are deleted; summaries stay. */
async function postSessionRetention(request: Request) {
  const caller = await requireAgentCaller(request)
  const deleted = await new ChatSessionService(new PostgresChatSessionRepository()).purgeExpired(caller.htxCode, new Date())
  // Finished care requests keep the grounding JSON of their moment: 7 days is enough to look at a handoff, then they go.
  const careRequestsDeleted = await new PostgresCareRequestRepository().deleteFinishedBefore(caller.htxCode, new Date(Date.now() - CARE_REQUEST_RETENTION_DAYS * 86_400_000))
  return NextResponse.json({ data: { deleted, care_requests_deleted: careRequestsDeleted } })
}

export const POST = withErrorHandler(postSessionRetention)

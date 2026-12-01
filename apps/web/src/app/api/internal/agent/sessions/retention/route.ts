// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** The daily retention of the agent: raw chat messages of this cooperative older than 90 days are deleted; summaries stay. */
async function postSessionRetention(request: Request) {
  const caller = await requireAgentCaller(request)
  const deleted = await new ChatSessionService(new PostgresChatSessionRepository()).purgeExpired(caller.htxCode, new Date())
  return NextResponse.json({ data: { deleted } })
}

export const POST = withErrorHandler(postSessionRetention)

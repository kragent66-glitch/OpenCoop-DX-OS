// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** The 15-minute scan of the agent: customer sessions of this cooperative waiting 4 hours or more get `chat.session.idle`, once per waiting episode; handed-off sessions silent for 7 days are closed. */
async function postIdleScan(request: Request) {
  const caller = await requireAgentCaller(request)
  const service = new ChatSessionService(new PostgresChatSessionRepository())
  const now = new Date()
  const notified = await service.scanIdle(caller.htxCode, now)
  // The same call closes handed-off sessions that no one has written to for 7 days.
  const closed = await service.closeStaleHandedOff(caller.htxCode, now)
  return NextResponse.json({ data: { notified, closed } })
}

export const POST = withErrorHandler(postIdleScan)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** The 15-minute scan of the agent: customer sessions of this cooperative waiting 4 hours or more get `chat.session.idle`, once per waiting episode. */
async function postIdleScan(request: Request) {
  const caller = await requireAgentCaller(request)
  const notified = await new ChatSessionService(new PostgresChatSessionRepository()).scanIdle(caller.htxCode, new Date())
  return NextResponse.json({ data: { notified } })
}

export const POST = withErrorHandler(postIdleScan)

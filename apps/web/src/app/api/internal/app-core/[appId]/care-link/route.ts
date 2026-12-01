// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { careEntryLink } from '@/application/care/entry-link'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

/** The "Hỏi HTX qua Telegram" link for the cooperative of the context, or null when care is off: lets a plugin's public page show the button. Needs `events` declared. */
async function careLink(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'events')
  return NextResponse.json({ url: await careEntryLink(caller.htxCode) })
}

export const GET = withErrorHandler(careLink)

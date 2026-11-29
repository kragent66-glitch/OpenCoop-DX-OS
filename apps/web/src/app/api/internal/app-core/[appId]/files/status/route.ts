// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'
import { assertOwnFileKey, requireKey } from '@/lib/api/app-files'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const files = new MinioAppFileStore()

async function getStatus(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'files')
  const key = requireKey(new URL(request.url).searchParams.get('key'))
  assertOwnFileKey(caller, key)
  return NextResponse.json({ status: await files.scanStatus(key) })
}

export const GET = withErrorHandler(getStatus)

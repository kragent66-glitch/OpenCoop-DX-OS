// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ConflictError } from '@/domain/errors'
import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'
import { assertOwnFileKey, requireKey } from '@/lib/api/app-files'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const files = new MinioAppFileStore()

async function getDownloadUrl(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'files')
  const body = await jsonBody(request)
  const key = requireKey(typeof body === 'object' && body !== null ? (body as { key?: unknown }).key : undefined)
  assertOwnFileKey(caller, key)
  if ((await files.scanStatus(key)) !== 'clean') throw new ConflictError('FILE_NOT_CLEAN', 'File has not been scanned clean')
  return NextResponse.json({ download_url: await files.createDownloadUrl(key) })
}

export const POST = withErrorHandler(getDownloadUrl)

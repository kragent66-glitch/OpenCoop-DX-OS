// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ValidationError } from '@/domain/errors'
import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'
import { APP_FILE_TYPES, APP_FILE_URL_SECONDS, MAX_APP_FILE_BYTES, buildFileKey, cleanFileName } from '@/lib/api/app-files'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

// Unknown keys are stripped: a body with its own htx_code or key never reaches the store.
const bodySchema = z.object({
  filename: z.string().min(1).max(255),
  content_type: z.enum(APP_FILE_TYPES),
  size_bytes: z.number().int().min(1).max(MAX_APP_FILE_BYTES),
})

const files = new MinioAppFileStore()

async function createUpload(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'files')
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'body')}'`)
  const name = cleanFileName(parsed.data.filename)
  if (name === null) throw new ValidationError("Invalid field 'filename'")
  const key = buildFileKey(caller, name)
  const uploadUrl = await files.createUploadUrl(key, APP_FILE_URL_SECONDS)
  return NextResponse.json({ key, upload_url: uploadUrl, expires_in: APP_FILE_URL_SECONDS }, { status: 201 })
}

export const POST = withErrorHandler(createUpload)

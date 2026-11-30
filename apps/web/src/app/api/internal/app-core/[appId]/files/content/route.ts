// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ConflictError, ValidationError } from '@/domain/errors'
import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'
import {
  MAX_APP_FILE_CONTENT_BYTES,
  assertOwnFileKey,
  bytesMatchType,
  isAppFileType,
  readBodyAtMost,
  requireKey,
} from '@/lib/api/app-files'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const files = new MinioAppFileStore()

/**
 * `PUT /files/content?key=` with the file's bytes as the body: for a plugin on the internal app network, which cannot
 * reach the upload URL of `POST /files` (that URL points at the public S3 address). The key is one `POST /files` gave
 * this app and cooperative; it is written once, so bytes the scanner already judged are never replaced. The object then
 * waits for the scanner like any other upload: `GET /files/status` says `pending` until it is scanned.
 */
async function putContent(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'files')
  const key = requireKey(new URL(request.url).searchParams.get('key'))
  assertOwnFileKey(caller, key)
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!isAppFileType(type)) throw new ValidationError("Invalid header 'content-type'")
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_APP_FILE_CONTENT_BYTES) return tooLarge()
  if (await files.exists(key)) throw new ConflictError('FILE_EXISTS', 'A file is already stored under this key')
  const bytes = await readBodyAtMost(request, MAX_APP_FILE_CONTENT_BYTES)
  if (bytes === null) return tooLarge()
  if (bytes.byteLength === 0) throw new ValidationError("Invalid field 'body'")
  if (!bytesMatchType(type, bytes)) throw new ValidationError("The body is not a file of type 'content-type'")
  await files.putContent(key, bytes, type)
  return NextResponse.json({ key, size_bytes: bytes.byteLength, status: 'pending' }, { status: 201 })
}

function tooLarge() {
  return NextResponse.json(
    { error: { code: 'FILE_TOO_LARGE', message: `The body is over ${MAX_APP_FILE_CONTENT_BYTES} bytes` } },
    { status: 413 },
  )
}

export const PUT = withErrorHandler(putContent)

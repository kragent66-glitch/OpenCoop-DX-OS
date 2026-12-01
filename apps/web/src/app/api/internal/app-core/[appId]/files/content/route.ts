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

/**
 * `GET /files/content?key=`: the bytes of a clean file, for a plugin that hands a file to its user. The plugin's pages
 * are served under `/apps/<id>/` and the web refuses a redirect elsewhere, so the presigned URL of
 * `POST /files/download-url` cannot be used from a page; the plugin streams these bytes back itself. Only a clean file
 * is served (409 `FILE_NOT_CLEAN` while pending or quarantined); the 10 MB cap of `PUT` holds here too.
 */
async function getContent(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'files')
  const key = requireKey(new URL(request.url).searchParams.get('key'))
  assertOwnFileKey(caller, key)
  const content = await files.readCleanContent(key, MAX_APP_FILE_CONTENT_BYTES)
  if (content === 'not_clean') throw new ConflictError('FILE_NOT_CLEAN', 'File has not been scanned clean')
  if (content === 'too_large') return tooLarge()
  const type = isAppFileType(content.contentType) ? content.contentType : 'application/octet-stream'
  return new NextResponse(new Uint8Array(content.bytes), {
    status: 200,
    headers: {
      'content-type': type,
      'content-length': String(content.bytes.byteLength),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  })
}

function tooLarge() {
  return NextResponse.json(
    { error: { code: 'FILE_TOO_LARGE', message: `The body is over ${MAX_APP_FILE_CONTENT_BYTES} bytes` } },
    { status: 413 },
  )
}

export const PUT = withErrorHandler(putContent)
export const GET = withErrorHandler(getContent)

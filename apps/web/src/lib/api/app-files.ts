// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { randomUUID } from 'node:crypto'
import { ForbiddenError, ValidationError } from '@/domain/errors'

export const MAX_APP_FILE_BYTES = 50 * 1024 * 1024
export const APP_FILE_URL_SECONDS = 300
export const APP_FILE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const

/**
 * The largest body `PUT /files/content` takes. Smaller than the 50 MB of an upload URL: the bytes go through the web,
 * which holds them in memory while it writes them to the bucket.
 */
export const MAX_APP_FILE_CONTENT_BYTES = 10 * 1024 * 1024

export type AppFileType = (typeof APP_FILE_TYPES)[number]

export function isAppFileType(value: string): value is AppFileType {
  return (APP_FILE_TYPES as readonly string[]).includes(value)
}

const startsWith = (bytes: Uint8Array, ...prefix: number[]) => prefix.every((b, i) => bytes[i] === b)

/**
 * True when the first bytes look like the declared type: a cheap guard so a body labelled image/jpeg is a JPEG. It is not
 * a malware check (the scanner does that). CSV has no signature, so it only has to be free of NUL bytes in its first 4 KB.
 */
export function bytesMatchType(type: AppFileType, bytes: Uint8Array): boolean {
  switch (type) {
    case 'image/jpeg':
      return startsWith(bytes, 0xff, 0xd8, 0xff)
    case 'image/png':
      return startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    case 'image/webp':
      return startsWith(bytes, 0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    case 'application/pdf':
      return startsWith(bytes, 0x25, 0x50, 0x44, 0x46, 0x2d) // %PDF-
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) // a zip archive
    case 'text/csv':
      return bytes.length > 0 && !bytes.subarray(0, 4096).includes(0)
  }
}

/**
 * Reads the whole request body, refusing it as soon as it passes `max` bytes (a Content-Length can lie or be missing).
 * Returns null when the body is too large.
 */
export async function readBodyAtMost(request: Request, max: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array()
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

export const escapeRe =(s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const fold = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()

/**
 * Lower case, no accents (NFKD), every run of characters outside [a-z0-9.] becomes `-`, extension kept. A stem that is
 * empty after cleaning becomes `file` when the name has a usable extension; with no usable extension it is null.
 */
export function cleanFileName(name: string): string | null {
  const dot = name.lastIndexOf('.')
  const stem = fold(dot < 0 ? name : name.slice(0, dot)).replace(/[^a-z0-9.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
  const ext = dot < 0 ? '' : fold(name.slice(dot + 1)).replace(/[^a-z0-9]/g, '')
  if (stem === '' && ext === '') return null
  return `${stem === '' ? 'file' : stem}${ext === '' ? '' : `.${ext}`}`
}

/** `apps/<appId>/<htxCode>/<uuid>/<name>`: both ids come from the caller context, never from the request. */
export function buildFileKey(ctx: { appId: string; htxCode: string }, cleanName: string): string {
  return `apps/${ctx.appId}/${ctx.htxCode}/${randomUUID()}/${cleanName}`
}

/** Throws 403 unless `key` is exactly the shape the core makes, under the caller's own app and cooperative. */
export function assertOwnFileKey(ctx: { appId: string; htxCode: string }, key: string): void {
  const own = new RegExp(`^apps/${escapeRe(ctx.appId)}/${escapeRe(ctx.htxCode)}/[0-9a-f-]{36}/[a-z0-9][a-z0-9.-]*$`)
  if (!own.test(key)) throw new ForbiddenError('File key is outside this app and cooperative', 'KEY_NOT_OWNED')
}

export function requireKey(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > 1024) throw new ValidationError("Invalid field 'key'")
  return value
}

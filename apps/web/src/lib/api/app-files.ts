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

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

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

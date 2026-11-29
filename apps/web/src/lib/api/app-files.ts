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

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Lower case, no accents, every run of characters outside [a-z0-9.] becomes `-`; null when nothing usable is left. */
export function cleanFileName(name: string): string | null {
  const cleaned = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
  return cleaned === '' ? null : cleaned
}

/** `apps/<appId>/<htxCode>/<uuid>/<name>`: both ids come from the caller context, never from the request. */
export function buildFileKey(ctx: { appId: string; htxCode: string }, cleanName: string): string {
  return `apps/${ctx.appId}/${ctx.htxCode}/${randomUUID()}/${cleanName}`
}

/** Throws 403 unless `key` is exactly the shape the core makes, under the caller's own app and cooperative. */
export function assertOwnFileKey(ctx: { appId: string; htxCode: string }, key: string): void {
  const own = new RegExp(`^apps/${escapeRe(ctx.appId)}/${escapeRe(ctx.htxCode)}/[0-9a-f-]{36}/[a-z0-9][a-z0-9.-]*$`)
  if (!own.test(key)) throw new ForbiddenError('KEY_NOT_OWNED', 'File key is outside this app and cooperative')
}

export function requireKey(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > 1024) throw new ValidationError("Invalid field 'key'")
  return value
}

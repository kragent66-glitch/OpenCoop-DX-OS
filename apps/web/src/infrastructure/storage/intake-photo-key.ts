// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { randomUUID } from 'crypto'

export type IntakePhotoMime = 'image/jpeg' | 'image/png'

const EXTENSION: Record<IntakePhotoMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png' }
const NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$/

/** The key of a photo sent with a draft: `intake/<htx>/<uuid>.jpg|png` in the private bucket the scanner watches. */
export const intakePhotoKey = (htxCode: string, mime: IntakePhotoMime): string => `intake/${htxCode}/${randomUUID()}.${EXTENSION[mime]}`

/** True only for a key this module makes for that cooperative: nothing else is ever read or shown as an intake photo. */
export function isIntakeKeyOf(htxCode: string, key: string): boolean {
  const prefix = `intake/${htxCode}/`
  return key.startsWith(prefix) && NAME.test(key.slice(prefix.length))
}

export function intakeMimeOf(key: string): IntakePhotoMime | null {
  if (key.endsWith('.jpg')) return 'image/jpeg'
  if (key.endsWith('.png')) return 'image/png'
  return null
}

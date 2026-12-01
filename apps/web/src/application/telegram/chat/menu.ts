// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { signCallbackDataV2 } from '@/domain/telegram/callback-data'
import type { ReplyButton } from '../TelegramUpdateHandler'
import { openAppButton } from './mini-app'
import type { ChatRole } from './types'

export const MENU_LABEL = {
  today: 'Hôm nay',
  pending: 'Việc cần duyệt',
  journal: 'Ghi nhật ký',
  disease: 'Báo bệnh',
  ask: 'Hỏi',
} as const

export type MenuKey = keyof typeof MENU_LABEL

/**
 * The buttons of each role (contract C8), shown two per row. Only a farmer reports a disease (`disease.report`).
 */
export const MENU_BY_ROLE: Record<ChatRole, readonly MenuKey[]> = {
  farmer: ['today', 'journal', 'disease', 'ask'],
  officer: ['today', 'pending', 'journal', 'ask'],
  manager: ['today', 'pending', 'ask'],
}

/** Menu buttons carry the fixed token `menu`, so they stay valid until the user taps another step. */
/** Buttons of tea work: shown, and run, only for a cooperative with the `tea-core` pack. */
export const TEA_MENU_KEYS: readonly MenuKey[] = ['today', 'journal', 'disease']

/** `packs` is the cooperative's enabled packs; absent means no limit. */
export function menuKeyboard(role: ChatRole, callbackKey: string, packs?: readonly string[]): ReplyButton[][] {
  const keys = MENU_BY_ROLE[role].filter((key) => !packs || packs.includes('tea-core') || !TEA_MENU_KEYS.includes(key))
  const buttons = keys.map((key) => ({
    text: MENU_LABEL[key],
    callback_data: signCallbackDataV2(callbackKey, 'menu', key),
  }))
  const rows: ReplyButton[][] = []
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2))
  const openApp = openAppButton()
  if (openApp) rows.push([openApp])
  return rows
}

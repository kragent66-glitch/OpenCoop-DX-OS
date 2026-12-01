// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareChannel, CareKind, CareRole, CareStatus } from './types'

export const KIND_LABEL: Record<CareKind, string> = { sales: 'Bán hàng', cs: 'CSKH' }

export const CHANNEL_LABEL: Record<CareChannel, string> = { telegram: 'Telegram', zalo: 'Zalo', web: 'Web' }

export const STATUS_LABEL: Record<CareStatus, string> = {
  open: 'Đang mở',
  handed_off: 'Người đang tiếp nhận',
  closed: 'Đã đóng',
}

export const ROLE_PREFIX: Record<CareRole, string> = { user: 'Khách:', assistant: 'AI:', staff: 'Cán bộ:' }

export interface ConversationFilters {
  kind: '' | CareKind
  status: '' | CareStatus
}

/** Empty filters are left out of the query string, so the API applies no filter. */
export function buildConversationsUrl(filters: ConversationFilters, page: number): string {
  const params = new URLSearchParams()
  if (filters.kind) params.set('kind', filters.kind)
  if (filters.status) params.set('status', filters.status)
  params.set('page', String(page))
  return `/api/agent/conversations?${params.toString()}`
}

const RELATIVE_TIME = new Intl.RelativeTimeFormat('vi', { numeric: 'auto' })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
]

/** "5 phút trước", "3 giờ trước"; "vừa xong" under a minute; empty for a value that is not a date. */
export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000)
  if (Number.isNaN(seconds)) return ''
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size)
  if (!unit) return 'vừa xong'
  const [name, size] = unit
  return RELATIVE_TIME.format(Math.round(seconds / size), name)
}

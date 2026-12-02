// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { TaskStatus } from './types'

export const SOURCE_LABEL: Record<string, string> = {
  'care.complaint': 'Khiếu nại',
  'care.handoff': 'Khách chờ',
  'harvest.approve': 'Thu hoạch',
  'disease.inspection': 'Kiểm tra bệnh',
  'notification.households': 'Tưới',
}

export const STATUS_LABEL: Record<TaskStatus, string> = { open: 'Chưa làm', in_progress: 'Đang làm', done: 'Đã xong' }

/** An unknown source (a newer agent action) still shows something readable. */
export const sourceLabel = (kind: string): string => SOURCE_LABEL[kind] ?? 'Công việc'

/** `2026-12-03` as `03/12/2026`; anything else is shown as it came. */
export function formatDueDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}

/** Due dates are plain local days, so a string comparison with today's local day is exact. */
export function isOverdue(dueDate: string, status: TaskStatus, today: string): boolean {
  return status !== 'done' && dueDate < today
}

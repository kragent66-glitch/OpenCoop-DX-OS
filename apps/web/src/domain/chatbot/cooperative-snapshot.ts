// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { DRY_TEA_GRADE_LABELS } from '@/domain/processing/grades'
import { MONEY_ALERTS, type DirectorBoard } from '@/domain/board/views'

export type SnapshotRole = 'manager' | 'officer' | 'accountant'

const kg = (n: number) => `${n.toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kg`
const vnd = (s: string | number) => `${new Intl.NumberFormat('vi-VN').format(typeof s === 'string' ? BigInt(s) : s)} đ`

/** The cooperative's morning figures as short Vietnamese lines. The officer gets no money; the accountant no dry stock. */
export function formatCooperativeSnapshot(board: DirectorBoard, role: SnapshotRole): string {
  const money = role !== 'officer'
  const lines: string[] = [`Số liệu ngày ${board.today}:`]
  if (board.leaf) lines.push(`Búp tươi hôm nay: ${kg(board.leaf.net_kg)}, ${board.leaf.tickets} phiếu cân (hôm qua ${kg(board.leaf.yesterday_net_kg)}).`)
  if (money && board.prices) {
    lines.push(board.prices.published
      ? `Giá thu mua hôm nay: ${board.prices.grades.map(g => `${g.grade_name} ${vnd(g.price_vnd_per_kg)}/kg`).join('; ')}.`
      : 'Giá thu mua hôm nay: chưa công bố.')
  }
  if (money && board.payable) lines.push(`Phải trả xã viên: ${vnd(board.payable.total_vnd)}.`)
  if (role !== 'accountant' && board.dry_stock) {
    // One total and only the grades in stock: a small model took the first of several "0,0 kg" lines as the answer.
    const inStock = board.dry_stock.grades.filter(g => g.kg > 0)
    const total = inStock.reduce((sum, g) => sum + g.kg, 0)
    lines.push(inStock.length
      ? `Tồn chè khô: tổng ${kg(total)} (${inStock.map(g => `${DRY_TEA_GRADE_LABELS[g.grade]}: ${kg(g.kg)}`).join('; ')}).`
      : `Tồn chè khô: không còn (${kg(0)}).`)
  }
  if (money && board.receivables) lines.push(`Khách nợ HTX: ${vnd(board.receivables.outstanding_vnd)}, ${board.receivables.overdue_count} đơn quá hạn.`)
  const alerts = (board.alerts ?? []).filter(a => money || !MONEY_ALERTS.includes(a.kind))
  if (alerts.length) lines.push(`Cảnh báo: ${alerts.map(a => a.message).join('; ')}.`)
  return lines.join('\n')
}

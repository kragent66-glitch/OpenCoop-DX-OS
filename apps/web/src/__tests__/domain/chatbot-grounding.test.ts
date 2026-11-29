// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { sanitizeGroundedReply, stripThinkBlocks } from '@/domain/chatbot/grounding'
import { formatCooperativeSnapshot } from '@/domain/chatbot/cooperative-snapshot'
import type { DirectorBoard } from '@/domain/board/views'

describe('stripThinkBlocks', () => {
  it('removes closed and unclosed think blocks', () => {
    expect(stripThinkBlocks('<think>a 9999</think>Xin chào')).toBe('Xin chào')
    expect(stripThinkBlocks('Xin chào <think>chưa xong 123')).toBe('Xin chào')
  })
})

describe('sanitizeGroundedReply', () => {
  const context = 'Hôm nay cân 142,5 kg búp tươi. Tồn chè khô Móc câu: 30 kg. Hết cách ly 2026-12-02.'
  it('drops sentences with numbers that are in neither the snapshot nor the question', () => {
    const raw = '<think>9999</think>Hôm nay HTX cân được 142,5 kg búp tươi. Doanh thu đạt 888 triệu đồng. Hết cách ly ngày 2026-12-02.'
    const res = sanitizeGroundedReply(raw, context, 'Dự phòng')
    expect(res.reply).toContain('142,5 kg')
    expect(res.reply).toContain('2026-12-02')
    expect(res.reply).not.toContain('888')
    expect(res.strippedUnverifiedSentences).toBe(1)
  })
  it('accepts a number that the user typed', () => {
    expect(sanitizeGroundedReply('Bạn hỏi 77 kg thì chưa có số liệu.', 'x', 'F', 'cân 77 kg?').reply).toContain('77')
  })
  it('matches 24.000 and 24000 as the same number', () => {
    expect(sanitizeGroundedReply('Giá 24000 đ/kg.', 'Giá 24.000 đ/kg', 'F').reply).toBe('Giá 24000 đ/kg.')
  })
  it('falls back to the summary when nothing is grounded', () => {
    const res = sanitizeGroundedReply('<think>x', context, 'Dự phòng')
    expect(res).toEqual({ reply: 'Dự phòng', strippedUnverifiedSentences: 0 })
    expect(sanitizeGroundedReply('Lãi 999 triệu.', context, 'Dự phòng').reply).toBe('Dự phòng')
  })
})

describe('formatCooperativeSnapshot', () => {
  const board: DirectorBoard = {
    today: '2026-11-29',
    leaf: { net_kg: 142.5, amount_vnd: '3420000', tickets: 6, yesterday_net_kg: 100 },
    prices: { published: true, grades: [{ grade_id: 'g1', grade_name: 'Loại 1', price_vnd_per_kg: 24000 }] },
    payable: { unpaid_lines_vnd: '0', unsettled_leaf_vnd: '5000000', unsettled_advances_vnd: '0', total_vnd: '5000000' },
    dry_stock: { grades: [{ grade: 'MOC_CAU', kg: 30 }], forecast_dry_kg_14d: null },
    receivables: { outstanding_vnd: '0', overdue_count: 0, overdue_vnd: '0', top: [] },
    alerts: [{ kind: 'PARCELS_IN_WITHDRAWAL', count: 1, message: '1 nương đang trong thời gian cách ly', href: '/x' }],
  }
  it('writes Vietnamese number formats', () => {
    const text = formatCooperativeSnapshot(board, 'manager')
    expect(text).toContain('142,5 kg')
    expect(text).toContain('24.000 đ')
    expect(text).toContain('Móc câu: 30,0 kg')
    expect(text).toContain('1 nương đang trong thời gian cách ly')
  })
  it('keeps money out of the officer snapshot', () => {
    const text = formatCooperativeSnapshot(board, 'officer')
    expect(text).not.toContain('5.000.000')
    expect(text).not.toContain('24.000')
    expect(text).toContain('142,5 kg')
  })
  it('states the dry stock total and only the grades in stock', () => {
    // A small model read the first "0,0 kg" of five grades as the answer; a total line and no empty grades leave one number.
    const grades = [{ grade: 'DINH' as const, kg: 0 }, { grade: 'TOM_NON' as const, kg: 6 }, { grade: 'MOC_CAU' as const, kg: 0 }]
    const text = formatCooperativeSnapshot({ ...board, dry_stock: { grades, forecast_dry_kg_14d: null } }, 'manager')
    expect(text).toContain('Tồn chè khô: tổng 6,0 kg (Tôm nõn: 6,0 kg).')
    expect(text).not.toContain('Đinh')
  })
  it('says plainly when no dry tea is in stock', () => {
    const text = formatCooperativeSnapshot({ ...board, dry_stock: { grades: [{ grade: 'DINH', kg: 0 }], forecast_dry_kg_14d: null } }, 'manager')
    expect(text).toContain('Tồn chè khô: không còn (0,0 kg).')
  })
  it('keeps dry stock out of the accountant snapshot', () => {
    expect(formatCooperativeSnapshot(board, 'accountant')).not.toContain('Móc câu')
  })
})

it('matches 30 kg against 30,0 kg in the snapshot', () => {
  expect(sanitizeGroundedReply('Còn 30 kg.', 'Móc câu: 30,0 kg', 'F').reply).toBe('Còn 30 kg.')
})

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { MIN_PROBATION_DECISIONS } from '@/domain/agent/autopilot'

/** Journal entries plus leaf tickets a cooperative needs before a score means anything. */
export const MIN_OPERATING_RECORDS = 5

/** Counts the score is computed from; the 30 day figures end today. */
export interface HpdiRawMetrics {
  journalTotal: number
  journalReviewed: number
  ticketTotal: number
  tickets30d: number
  tickets30dValid: number
  tickets30dWithCycle: number
  householdTotal: number
  householdLinked: number
  batchesFinished30d: number
  batchesInBand30d: number
  /** A person's decisions on AI proposals in 30 days, and how many matched what the AI would have done. */
  aiSample: number
  aiMatched: number
}

export interface HpdiMetric {
  labelVi: string
  /** 0 to 100, or null without data. */
  value: number | null
  /** What the number is computed from, in words. */
  basisVi: string
}

export interface HpdiSpaceScore {
  space: 'H' | 'P' | 'D' | 'I'
  nameVi: string
  score: number | null
  metrics: HpdiMetric[]
}

export interface HpdiMaturityView {
  ready: boolean
  overall: number | null
  spaces: HpdiSpaceScore[]
  nextStepVi: string
  basisRecordCount: number
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null)

const mean = (values: (number | null)[]) => {
  const known = values.filter((v): v is number => v !== null)
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null
}

function metric(labelVi: string, part: number, whole: number, unitVi: string, noDataVi: string): HpdiMetric {
  return { labelVi, value: percent(part, whole), basisVi: whole > 0 ? `${part}/${whole} ${unitVi}` : noDataVi }
}

/**
 * A self-assessment from the cooperative's own records, not an official scale. Each space is the mean of the
 * sub-metrics that have data; below MIN_OPERATING_RECORDS nothing is scored (no records is not "100 points").
 */
export function computeHpdiMaturity(raw: HpdiRawMetrics): HpdiMaturityView {
  const basisRecordCount = raw.journalTotal + raw.ticketTotal
  if (basisRecordCount < MIN_OPERATING_RECORDS) {
    return {
      ready: false, overall: null, spaces: [], basisRecordCount,
      nextStepVi: `Chưa đủ dữ liệu để tính: cần ít nhất ${MIN_OPERATING_RECORDS} nhật ký và phiếu cân (hiện có ${basisRecordCount}).`,
    }
  }
  const aiReady = raw.aiSample >= MIN_PROBATION_DECISIONS
  const space = (code: HpdiSpaceScore['space'], nameVi: string, metrics: HpdiMetric[]): HpdiSpaceScore =>
    ({ space: code, nameVi, score: mean(metrics.map(m => m.value)), metrics })
  const spaces = [
    space('H', 'Con người', [
      metric('Hộ có tài khoản', raw.householdLinked, raw.householdTotal, 'hộ đã có tài khoản đăng nhập', 'Chưa có hộ nào'),
    ]),
    space('P', 'Quy trình', [
      metric('Mẻ sao trong khoảng chuẩn', raw.batchesInBand30d, raw.batchesFinished30d, 'mẻ đã xong trong 30 ngày nằm trong khoảng chuẩn', 'Chưa có mẻ nào xong trong 30 ngày'),
      metric('Nhật ký đã được cán bộ xem', raw.journalReviewed, raw.journalTotal, 'nhật ký đã được cán bộ xem', 'Chưa có nhật ký'),
    ]),
    space('D', 'Dữ liệu', [
      metric('Phiếu cân gắn lứa hái', raw.tickets30dWithCycle, raw.tickets30dValid, 'phiếu cân hợp lệ trong 30 ngày có gắn lứa', 'Chưa có phiếu cân trong 30 ngày'),
      metric('Phiếu cân không phải hủy', raw.tickets30dValid, raw.tickets30d, 'phiếu cân trong 30 ngày không bị hủy', 'Chưa có phiếu cân trong 30 ngày'),
    ]),
    space('I', 'Trí tuệ', [{
      labelVi: 'AI khớp quyết định của người',
      value: aiReady ? percent(raw.aiMatched, raw.aiSample) : null,
      basisVi: aiReady ? `${raw.aiMatched}/${raw.aiSample} quyết định trong 30 ngày` : `Mới có ${raw.aiSample} quyết định, cần ít nhất ${MIN_PROBATION_DECISIONS}`,
    }]),
  ]
  const scored = spaces.filter(s => s.score !== null)
  const weakest = scored.reduce<HpdiSpaceScore | null>((w, s) => (!w || s.score! < w.score! ? s : w), null)
  return {
    ready: true,
    overall: mean(spaces.map(s => s.score)),
    spaces,
    basisRecordCount,
    nextStepVi: weakest ? `Nên cải thiện trước: ${weakest.nameVi} (${weakest.score}/100).` : '',
  }
}

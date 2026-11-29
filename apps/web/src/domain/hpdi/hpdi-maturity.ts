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
  /** Leaf tickets weighed in the 30 days, and those whose parcel had no withdrawal running at weighing time. */
  phiTickets30d: number
  phiPassed30d: number
  /** Parcels that ever sent a sensor reading, and those that sent one in the last 24 hours. */
  sensorParcels: number
  sensorParcelsFresh24h: number
  /** Proposals a person decided in 30 days, and those a person approved. */
  proposalsDecided30d: number
  proposalsApproved30d: number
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

/** One space's share of the work done, with the counts it came from. */
export interface HpdiShare {
  space: 'H' | 'P' | 'D' | 'I'
  nameVi: string
  /** Percent, one decimal; the four shares sum to 100. */
  percent: number
  numerator: number | null
  denominator: number | null
  sourceVi: string
}

export interface HpdiMaturityView {
  ready: boolean
  overall: number | null
  spaces: HpdiSpaceScore[]
  /** Null until there are enough records. */
  shares: HpdiShare[] | null
  nextStepVi: string
  basisRecordCount: number
}

/** P, D and I each take at most this many points of the 100; H keeps the rest. */
export const SHARE_CAP = 30

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null)

const mean = (values: (number | null)[]) => {
  const known = values.filter((v): v is number => v !== null)
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null
}

function metric(labelVi: string, part: number, whole: number, unitVi: string, noDataVi: string): HpdiMetric {
  return { labelVi, value: percent(part, whole), basisVi: whole > 0 ? `${part}/${whole} ${unitVi}` : noDataVi }
}

const oneDecimal = (n: number) => Math.round(n * 10) / 10

/** P, D and I are SHARE_CAP times their evidence ratio (0 with no denominator); H = 100 minus the three. */
export function computeHpdiShares(raw: HpdiRawMetrics): HpdiShare[] {
  const axis = (space: 'P' | 'D' | 'I', nameVi: string, part: number, whole: number, sourceVi: string, noneVi: string): HpdiShare =>
    ({ space, nameVi, percent: whole > 0 ? oneDecimal((SHARE_CAP * part) / whole) : 0, numerator: part, denominator: whole, sourceVi: whole > 0 ? sourceVi : noneVi })
  const p = axis('P', 'Quy trình', raw.phiPassed30d, raw.phiTickets30d,
    `${raw.phiPassed30d}/${raw.phiTickets30d} phiếu cân 30 ngày trên nương đã hết thời gian cách ly lúc cân`, 'Chưa có phiếu cân trong 30 ngày')
  const d = axis('D', 'Dữ liệu', raw.sensorParcelsFresh24h, raw.sensorParcels,
    `${raw.sensorParcelsFresh24h}/${raw.sensorParcels} thửa có cảm biến gửi số đo trong 24 giờ qua`, 'Không tính được: chưa có thửa nào gắn cảm biến')
  const i = axis('I', 'Trí tuệ', raw.proposalsApproved30d, raw.proposalsDecided30d,
    `${raw.proposalsApproved30d}/${raw.proposalsDecided30d} đề xuất của AI được người duyệt trong 30 ngày`, 'Chưa có đề xuất nào được người quyết định trong 30 ngày')
  const h: HpdiShare = {
    space: 'H', nameVi: 'Con người', percent: oneDecimal(100 - p.percent - d.percent - i.percent), numerator: null, denominator: null,
    sourceVi: 'Phần còn lại: 100% trừ phần của P, D và I',
  }
  return [h, p, d, i]
}

/**
 * A self-assessment from the cooperative's own records, not an official scale. Each space is the mean of the
 * sub-metrics that have data; below MIN_OPERATING_RECORDS nothing is scored (no records is not "100 points").
 */
export function computeHpdiMaturity(raw: HpdiRawMetrics): HpdiMaturityView {
  const basisRecordCount = raw.journalTotal + raw.ticketTotal
  if (basisRecordCount < MIN_OPERATING_RECORDS) {
    return {
      ready: false, overall: null, spaces: [], shares: null, basisRecordCount,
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
    shares: computeHpdiShares(raw),
    basisRecordCount,
    nextStepVi: weakest ? `Nên cải thiện trước: ${weakest.nameVi} (${weakest.score}/100).` : '',
  }
}

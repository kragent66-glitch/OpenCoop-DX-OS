// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export interface RoastingCurveSummary {
  readings_count: number
  peak_roast_c: number | null
  /** Minutes the pan stayed inside the kill-green band (240-300 C). */
  hold_minutes_240c: number
  /** Trapezoid integral of (roast temperature - 100 C) over time, in C x minutes. */
  heat_work_c_min: number
  peak_dry_c: number | null
  /** A temperature stream with five or more readings and no variance at all: a stuck or faked sensor. */
  synthetic_flatline: boolean
  verified: boolean
}

export interface BatchReading { sensor: string; ts: Date; value: number }

const BAND = { min: 240, max: 300 }
const PEAK_LIMIT = 310
const MIN_HOLD_MINUTES = 2
const FLATLINE_MIN_READINGS = 5
const MINUTE = 60_000

/** Summary of one batch's roasting and drying readings; null when there are none. Pure. */
export function evaluateRoastingCurve(readings: BatchReading[]): RoastingCurveSummary | null {
  if (readings.length === 0) return null
  const bySensor = (name: string) => readings.filter(r => r.sensor === name).sort((a, b) => a.ts.getTime() - b.ts.getTime())
  const roast = bySensor('roast_temp')
  const dry = bySensor('dry_temp')

  let heat = 0
  let hold = 0
  for (let i = 1; i < roast.length; i++) {
    const minutes = (roast[i].ts.getTime() - roast[i - 1].ts.getTime()) / MINUTE
    const [a, b] = [roast[i - 1].value, roast[i].value]
    heat += ((Math.max(0, a - 100) + Math.max(0, b - 100)) / 2) * minutes
    // shortcut: a segment counts as held when its mean temperature is in the band; upgrade to interpolation if curves get sparse
    const mean = (a + b) / 2
    if (mean >= BAND.min && mean <= BAND.max) hold += minutes
  }

  const peak = (rows: BatchReading[]) => (rows.length ? Math.max(...rows.map(r => r.value)) : null)
  const flat = (rows: BatchReading[]) => rows.length >= FLATLINE_MIN_READINGS && rows.every(r => r.value === rows[0].value)
  const synthetic_flatline = flat(roast) || flat(dry)
  const peak_roast_c = peak(roast)

  return {
    readings_count: readings.length,
    peak_roast_c,
    hold_minutes_240c: hold,
    heat_work_c_min: heat,
    peak_dry_c: peak(dry),
    synthetic_flatline,
    verified: !synthetic_flatline && peak_roast_c !== null && peak_roast_c >= BAND.min && peak_roast_c <= PEAK_LIMIT && hold >= MIN_HOLD_MINUTES,
  }
}

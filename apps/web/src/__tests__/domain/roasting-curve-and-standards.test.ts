// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { evaluateRoastingCurve } from '@/domain/processing/roasting-curve'
import { isValidGtin, toEpcisDocument, toNgsiLdEntities } from '@/domain/standards/epcis-ngsi'
import { isPublicResourcePath } from '@/lib/contracts/public-resource-path'
import type { LotTraceData } from '@/domain/entities/lot-trace-data'

const at = (min: number) => new Date(Date.UTC(2026, 10, 28, 1, min))
const roast = (temps: number[]) => temps.map((value, i) => ({ sensor: 'roast_temp', ts: at(i * 2), value }))

describe('evaluateRoastingCurve', () => {
  it('returns null without readings', () => {
    expect(evaluateRoastingCurve([])).toBeNull()
  })

  it('verifies a kill-green curve and computes the trapezoid heat work', () => {
    const curve = evaluateRoastingCurve([...roast([120, 200, 255, 268, 262, 250, 180]), { sensor: 'dry_temp', ts: at(0), value: 95 }])!
    expect(curve.peak_roast_c).toBe(268)
    expect(curve.peak_dry_c).toBe(95)
    expect(curve.hold_minutes_240c).toBe(6)
    // excess over 100: 20,100,155,168,162,150,80 -> trapezoids x 2 min
    expect(curve.heat_work_c_min).toBeCloseTo(2 * ((20 + 100) / 2 + (100 + 155) / 2 + (155 + 168) / 2 + (168 + 162) / 2 + (162 + 150) / 2 + (150 + 80) / 2))
    expect(curve.synthetic_flatline).toBe(false)
    expect(curve.verified).toBe(true)
  })

  it('does not verify a constant flatline stream', () => {
    const flat = evaluateRoastingCurve(roast([260, 260, 260, 260, 260, 260]))!
    expect(flat.synthetic_flatline).toBe(true)
    expect(flat.verified).toBe(false)
  })

  it('does not verify a curve that never reaches the kill-green band', () => {
    expect(evaluateRoastingCurve(roast([100, 150, 200, 220, 180]))!.verified).toBe(false)
  })

  it('does not verify a peak above the allowed band', () => {
    expect(evaluateRoastingCurve(roast([250, 320, 280, 260]))!.verified).toBe(false)
  })
})

describe('GS1 and public path', () => {
  it('checks length and check digit', () => {
    expect(isValidGtin('4006381333931')).toBe(true) // GTIN-13
    expect(isValidGtin('04006381333931')).toBe(true) // GTIN-14 with leading zero
    expect(isValidGtin('96385074')).toBe(true) // GTIN-8
    expect(isValidGtin('4006381333932')).toBe(false)
    expect(isValidGtin('123456789')).toBe(false)
    expect(isValidGtin('abcdefgh')).toBe(false)
  })

  it('serves /01/<gtin>/10/<lot> without a session', () => {
    expect(isPublicResourcePath('/01/4006381333931/10/TC-CHE-A3-001')).toBe(true)
    expect(isPublicResourcePath('/01/4006381333931/10/a/b')).toBe(false)
  })
})

const trace = {
  lot_code: 'TC-CHE-A3-001', commodity: 'Chè', status: 'QR_EXPORTED', quality_grade: null,
  packaging_date: new Date('2026-11-20T00:00:00Z'), total_weight_kg: 12.5, created_at: new Date('2026-11-19T00:00:00Z'),
  parcels: [{ parcel_code: 'P-TC-001', area_ha: 1, household_name: '', crop_type: 'Chè', status: 'ACTIVE' }],
  journal_summaries: [], certificate_keys: [], htx_name: 'HTX TC',
  batches: [{ batch_code: 'TC-MS-20261120-01', processed_on: '2026-11-20', master_name: null, fresh_kg: 50, dry_kg: 12.5, recovery_ratio: 4, out_of_band: false, grade: 'A', kg_in_lot: 12.5, ticket_count: 3, parcel_codes: ['P-TC-001'] }],
} as unknown as LotTraceData

describe('EPCIS and NGSI-LD', () => {
  it('builds an EPCIS 2.0 document with the lot and its batches and no names', () => {
    const doc = toEpcisDocument(trace, '4006381333931', 'https://dx.example') as any
    expect(doc.type).toBe('EPCISDocument')
    expect(doc.schemaVersion).toBe('2.0')
    const events = doc.epcisBody.eventList
    expect(events[0].type).toBe('ObjectEvent')
    expect(events[0].quantityList[0].epcClass).toBe('https://id.gs1.org/01/4006381333931/10/TC-CHE-A3-001')
    expect(events.some((e: any) => e.type === 'TransformationEvent')).toBe(true)
    expect(JSON.stringify(doc)).not.toMatch(/household|master/i)
  })

  it('serialises NGSI-LD entities with codes, areas and states only', () => {
    const out = toNgsiLdEntities('TC',
      [{ parcel_code: 'P-TC-001', area_ha: 1.5, crop_type: 'Chè', status: 'ACTIVE' }],
      [{ batch_code: 'TC-MS-20261120-01', processed_on: new Date('2026-11-20T00:00:00Z'), status: 'DONE', fresh_kg: 50, dry_kg: 12.5, recovery_ratio: 4 }]) as any[]
    expect(out[0]).toMatchObject({ id: 'urn:ngsi-ld:AgriParcel:TC:P-TC-001', type: 'AgriParcel', area: { type: 'Property', value: 1.5 } })
    expect(out[1]).toMatchObject({ id: 'urn:ngsi-ld:TeaProcessingBatch:TC:TC-MS-20261120-01', type: 'TeaProcessingBatch' })
    expect(out.every(e => e['@context'])).toBe(true)
  })
})

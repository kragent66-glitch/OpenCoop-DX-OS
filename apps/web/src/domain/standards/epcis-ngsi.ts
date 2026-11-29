// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { LotTraceData } from '@/domain/entities/lot-trace-data'

/** GS1 GTIN-8/12/13/14: right length and a correct check digit. The GTIN is the one printed on the label; it is not stored. */
export function isValidGtin(gtin: string): boolean {
  if (!/^\d+$/.test(gtin) || ![8, 12, 13, 14].includes(gtin.length)) return false
  const digits = gtin.split('').map(Number)
  const check = digits.pop()!
  // Weights 3,1,3,... from the digit next to the check digit.
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}

const isoDay = (day: string | Date) => (typeof day === 'string' ? `${day}T00:00:00+07:00` : day.toISOString())

/**
 * EPCIS 2.0 JSON-LD for a lot. `trace` must already be the public view (names hidden); no person is written here anyway.
 * One ObjectEvent for the lot, one TransformationEvent per processing batch.
 */
export function toEpcisDocument(trace: LotTraceData, gtin: string, baseUrl: string): Record<string, unknown> {
  const lotClass = `https://id.gs1.org/01/${gtin}/10/${trace.lot_code}`
  const eventTime = isoDay(trace.packaging_date ?? trace.created_at)
  const batches = trace.batches ?? []
  return {
    '@context': ['https://ref.gs1.org/standards/epcis/2.0.0/epcis-context.jsonld'],
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: new Date().toISOString(),
    epcisBody: {
      eventList: [
        {
          type: 'ObjectEvent',
          eventTime,
          eventTimeZoneOffset: '+07:00',
          action: 'ADD',
          bizStep: 'commissioning',
          quantityList: [{ epcClass: lotClass, quantity: trace.total_weight_kg ?? 0, uom: 'KGM' }],
          sourceList: trace.htx_name ? [{ type: 'owning_party', source: trace.htx_name }] : [],
          'dxos:traceUrl': `${baseUrl}/q/${encodeURIComponent(trace.lot_code)}`,
        },
        ...batches.map(b => ({
          type: 'TransformationEvent',
          eventTime: isoDay(b.processed_on),
          eventTimeZoneOffset: '+07:00',
          bizStep: 'transforming',
          transformationID: b.batch_code,
          inputQuantityList: [{ epcClass: `urn:dxos:fresh-leaf:${b.batch_code}`, quantity: b.fresh_kg, uom: 'KGM' }],
          outputQuantityList: [{ epcClass: lotClass, quantity: b.kg_in_lot, uom: 'KGM' }],
        })),
      ],
    },
  }
}

export interface NgsiParcelRow { parcel_code: string; area_ha: number; crop_type: string; status: string }
export interface NgsiBatchRow { batch_code: string; processed_on: Date; status: string; fresh_kg: number | null; dry_kg: number | null; recovery_ratio: number | null }

export const NGSI_CONTEXT = 'https://uri.etsi.org/ngsi-ld/v1/ngsi-ld-core-context.jsonld'
const prop = (value: unknown) => ({ type: 'Property', value })

/** ETSI NGSI-LD entities for one cooperative: codes, areas, quantities and states only, no people. */
export function toNgsiLdEntities(htxCode: string, parcels: NgsiParcelRow[], batches: NgsiBatchRow[]): Record<string, unknown>[] {
  return [
    ...parcels.map(p => ({
      id: `urn:ngsi-ld:AgriParcel:${htxCode}:${p.parcel_code}`,
      type: 'AgriParcel',
      category: prop(['tea']),
      cropType: prop(p.crop_type),
      area: { ...prop(p.area_ha), unitCode: 'HAR' },
      status: prop(p.status),
      '@context': NGSI_CONTEXT,
    })),
    ...batches.map(b => ({
      id: `urn:ngsi-ld:TeaProcessingBatch:${htxCode}:${b.batch_code}`,
      type: 'TeaProcessingBatch',
      processedOn: prop(b.processed_on.toISOString().slice(0, 10)),
      status: prop(b.status),
      freshKg: prop(b.fresh_kg),
      dryKg: prop(b.dry_kg),
      recoveryRatio: prop(b.recovery_ratio),
      '@context': NGSI_CONTEXT,
    })),
  ]
}

export interface NgsiParcelTwinRow extends NgsiParcelRow {
  centroid_lat: number | null
  centroid_lng: number | null
  /** Newest cycle first; only the first is used. */
  crop_cycles: { season: string | null; sowed_at: Date | null; harvested_at: Date | null; estimated_harvest_date: Date | null }[]
}
export interface NgsiReading { sensor: string; value: number; ts: Date }

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
/** soil_moisture -> soilMoisture: NGSI-LD attribute names are camelCase. */
export const attrName = (sensor: string) => sensor.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())

/** The digital twin of one parcel as an NGSI-LD AgriParcel: location, current cycle and the latest value of each sensor. */
export function toNgsiLdParcelTwin(htxCode: string, parcel: NgsiParcelTwinRow, readings: NgsiReading[]): Record<string, unknown> {
  const [entity] = toNgsiLdEntities(htxCode, [parcel], [])
  const twin: Record<string, unknown> = { ...entity }
  if (parcel.centroid_lat !== null && parcel.centroid_lng !== null) {
    twin.location = { type: 'GeoProperty', value: { type: 'Point', coordinates: [parcel.centroid_lng, parcel.centroid_lat] } }
  }
  const cycle = parcel.crop_cycles[0]
  if (cycle) {
    twin.currentCycle = prop({ season: cycle.season, sowedAt: day(cycle.sowed_at), harvestedAt: day(cycle.harvested_at), estimatedHarvestDate: day(cycle.estimated_harvest_date) })
  }
  for (const r of readings) twin[attrName(r.sensor)] = { type: 'Property', value: r.value, observedAt: r.ts.toISOString() }
  return twin
}

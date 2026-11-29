/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { requireTenant } from '@/lib/api/tenant'
import { prisma } from '@/infrastructure/db/prisma.client'
import { toNgsiLdParcelTwin } from '@/domain/standards/epcis-ngsi'
import * as route from '@/app/api/iot/ngsi-ld/parcels/[code]/route'

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { parcel: { findFirst: jest.fn() }, $queryRaw: jest.fn() } }))

const parcel = {
  parcel_code: 'TC-A1', area_ha: 0.42, crop_type: 'Chè Kim Tuyên', status: 'ACTIVE', centroid_lat: 21.59, centroid_lng: 105.78,
  crop_cycles: [{ season: 'Lứa 6/2026', sowed_at: new Date('2026-10-20T00:00:00Z'), harvested_at: null, estimated_harvest_date: new Date('2026-12-05T00:00:00Z') }],
}
const readings = [
  { sensor: 'soil_moisture', value: 31.5, ts: new Date('2026-11-29T03:00:00Z') },
  { sensor: 'air_temp', value: 18.2, ts: new Date('2026-11-29T03:05:00Z') },
]
const signIn = (role: string) => (requireTenant as jest.Mock).mockResolvedValue({ userId: 'u1', role, htxCode: 'TC', htxProfileId: 'htx-tc' })
const call = (code: string) => route.GET(new Request(`http://x/api/iot/ngsi-ld/parcels/${code}`), { params: Promise.resolve({ code }) })

beforeEach(() => {
  jest.clearAllMocks()
  ;(prisma.parcel.findFirst as jest.Mock).mockResolvedValue(parcel)
  ;(prisma.$queryRaw as jest.Mock).mockResolvedValue(readings)
})

describe('toNgsiLdParcelTwin', () => {
  it('is one AgriParcel entity with location, the current cycle and each sensor as an observed Property', () => {
    const twin = toNgsiLdParcelTwin('TC', parcel, readings)
    expect(twin.id).toBe('urn:ngsi-ld:AgriParcel:TC:TC-A1')
    expect(twin.type).toBe('AgriParcel')
    expect(twin.location).toEqual({ type: 'GeoProperty', value: { type: 'Point', coordinates: [105.78, 21.59] } })
    expect(twin.currentCycle).toMatchObject({ type: 'Property', value: { season: 'Lứa 6/2026', estimatedHarvestDate: '2026-12-05' } })
    expect(twin.soilMoisture).toEqual({ type: 'Property', value: 31.5, observedAt: '2026-11-29T03:00:00.000Z' })
    expect(twin.airTemp).toEqual({ type: 'Property', value: 18.2, observedAt: '2026-11-29T03:05:00.000Z' })
    expect(twin['@context']).toContain('ngsi-ld-core-context')
  })

  it('leaves out location, cycle and readings it does not have', () => {
    const twin = toNgsiLdParcelTwin('TC', { ...parcel, centroid_lat: null, centroid_lng: null, crop_cycles: [] }, [])
    expect(twin).not.toHaveProperty('location')
    expect(twin).not.toHaveProperty('currentCycle')
    expect(Object.keys(twin).filter((k) => k.startsWith('soil'))).toEqual([])
  })
})

describe('GET /api/iot/ngsi-ld/parcels/[code]', () => {
  it('returns the twin as application/ld+json for manager and officer, scoped to their cooperative', async () => {
    for (const role of ['manager', 'officer']) {
      signIn(role)
      const res = await call('TC-A1')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/ld+json')
      expect((await res.json()).id).toBe('urn:ngsi-ld:AgriParcel:TC:TC-A1')
    }
    expect(prisma.parcel.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { parcel_code: 'TC-A1', household: { htx_profile_id: 'htx-tc' } } }))
  })

  it('is 404 for a parcel of another cooperative and 403 for farmer and accountant', async () => {
    signIn('manager')
    ;(prisma.parcel.findFirst as jest.Mock).mockResolvedValue(null)
    expect((await call('LB-A1')).status).toBe(404)
    for (const role of ['farmer', 'accountant']) {
      signIn(role)
      expect((await call('TC-A1')).status).toBe(403)
    }
  })

  it('still answers without readings when the telemetry table is missing', async () => {
    signIn('manager')
    ;(prisma.$queryRaw as jest.Mock).mockRejectedValue(new Error('relation "telemetry.sensor_readings" does not exist'))
    const res = await call('TC-A1')
    expect(res.status).toBe(200)
    expect(await res.json()).not.toHaveProperty('soilMoisture')
  })
})

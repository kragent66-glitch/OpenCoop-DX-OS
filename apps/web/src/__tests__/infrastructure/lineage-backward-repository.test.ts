/** @jest-environment node */
// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaLineageRepository } from '@/infrastructure/db/lineage/PrismaLineageRepository'

jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    lot: { findFirst: jest.fn() },
    processingBatch: { findMany: jest.fn() },
    freshLeafTicket: { findMany: jest.fn() },
    parcel: { findMany: jest.fn() },
    parcelCropCycle: { findMany: jest.fn() },
    journalEntry: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
  },
}))
const p = prisma as unknown as Record<string, Record<string, jest.Mock>> & { $queryRaw: jest.Mock }
const day = new Date('2026-11-10T03:00:00Z')

beforeEach(() => {
  jest.clearAllMocks()
  p.lot.findFirst.mockResolvedValue({ id: 'l1', lot_code: 'TC-L1', batch_sources: [{ output: { batch_id: 'b1' } }, { output: { batch_id: 'b1' } }], lot_parcels: [] })
  p.processingBatch.findMany.mockResolvedValue([{ id: 'b1', batch_code: 'TC-MS-1' }])
  p.freshLeafTicket.findMany.mockResolvedValue([
    { id: 't1', ticket_no: 'PC-1', parcel_id: 'p1', processing_batch_id: 'b1', cycle_id: 'c1', weighed_at: day },
    { id: 't2', ticket_no: 'PC-2', parcel_id: 'p1', processing_batch_id: 'b1', cycle_id: 'c1', weighed_at: day },
  ])
  p.parcel.findMany.mockResolvedValue([{ id: 'p1', parcel_code: 'TC-A1' }])
  p.parcelCropCycle.findMany.mockResolvedValue([{ id: 'c1', parcel_id: 'p1', season: 'Lứa 1' }])
  p.journalEntry.findMany.mockResolvedValue([{ id: 'e1', parcel_id: 'p1', cycle_id: 'c1', entry_date: day, activity_type: 'Spraying', activities: [{ activity_detail: 'Phun', product_name: 'Regent', safe_harvest_date: day }] }])
  p.$queryRaw.mockResolvedValue([{ table_name: 'lots', row_id: 'l1', event_id: '9', hash: 'ab'.repeat(32) }])
})

describe('PrismaLineageRepository.loadBackward', () => {
  it('reads one batched query per level, all scoped to the cooperative', async () => {
    const data = await new PrismaLineageRepository().loadBackward('h1', 'TC-L1')
    expect(data?.lot).toMatchObject({ id: 'l1', batch_ids: ['b1'] })
    expect(data?.proofs['lots:l1']).toEqual({ event_id: '9', hash: 'ab'.repeat(32) })
    for (const m of [p.lot.findFirst, p.processingBatch.findMany, p.freshLeafTicket.findMany, p.parcel.findMany, p.parcelCropCycle.findMany, p.journalEntry.findMany]) expect(m).toHaveBeenCalledTimes(1)
    expect(p.$queryRaw).toHaveBeenCalledTimes(1)
    expect(p.lot.findFirst.mock.calls[0][0].where).toEqual({ lot_code: 'TC-L1', htx_profile_id: 'h1' })
    expect(p.processingBatch.findMany.mock.calls[0][0].where).toMatchObject({ htx_profile_id: 'h1', id: { in: ['b1'] } })
    expect(p.freshLeafTicket.findMany.mock.calls[0][0].where).toMatchObject({ htx_profile_id: 'h1', status: 'VALID', processing_batch_id: { in: ['b1'] } })
    expect(p.parcel.findMany.mock.calls[0][0].where).toMatchObject({ household: { htx_profile_id: 'h1' }, id: { in: ['p1'] } })
    expect(p.parcelCropCycle.findMany.mock.calls[0][0].where).toMatchObject({ parcel: { household: { htx_profile_id: 'h1' } }, id: { in: ['c1'] } })
    expect(p.journalEntry.findMany.mock.calls[0][0].where).toMatchObject({ parcel: { household: { htx_profile_id: 'h1' } } })
  })

  it('answers null for a lot of another cooperative without reading further', async () => {
    p.lot.findFirst.mockResolvedValue(null)
    expect(await new PrismaLineageRepository().loadBackward('h2', 'TC-L1')).toBeNull()
    expect(p.freshLeafTicket.findMany).not.toHaveBeenCalled()
  })

  it('goes from lot_parcels when the lot has no batch, and survives a missing audit schema', async () => {
    p.lot.findFirst.mockResolvedValue({ id: 'l2', lot_code: 'OLD', batch_sources: [], lot_parcels: [{ parcel_id: 'p1', cycle_id: null }] })
    p.$queryRaw.mockRejectedValue(new Error('relation "audit.events" does not exist'))
    const data = await new PrismaLineageRepository().loadBackward('h1', 'OLD')
    expect(p.processingBatch.findMany).not.toHaveBeenCalled()
    expect(p.freshLeafTicket.findMany).not.toHaveBeenCalled()
    expect(data?.lot.legacy_links).toEqual([{ parcel_id: 'p1', cycle_id: null }])
    expect(data?.proofs).toEqual({})
  })
})

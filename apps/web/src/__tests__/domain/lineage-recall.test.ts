// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { buildRecallDrill, type LineageData } from '@/domain/lineage/lineage-graph'

const day = (d: string) => new Date(`${d}T03:00:00Z`)

const data: LineageData = {
  parcels: [{ id: 'p1', code: 'TC-A1' }, { id: 'p2', code: 'TC-A2' }, { id: 'p3', code: 'TC-B1' }],
  tickets: [
    { id: 't1', parcel_id: 'p1', batch_id: 'b1', weighed_at: day('2026-11-10') },
    { id: 't2', parcel_id: 'p2', batch_id: 'b1', weighed_at: day('2026-11-10') },
    { id: 't3', parcel_id: 'p3', batch_id: 'b2', weighed_at: day('2026-11-11') },
    { id: 't4', parcel_id: 'p1', batch_id: null, weighed_at: day('2026-11-12') },
  ],
  batches: [{ id: 'b1', code: 'TC-MS-1' }, { id: 'b2', code: 'TC-MS-2' }],
  lots: [
    { id: 'l1', code: 'TC-CHE-A3-001', weight_kg: 20, batch_ids: ['b1'], legacy_parcel_ids: ['p1'] },
    { id: 'l2', code: 'TC-CHE-B-002', weight_kg: 10, batch_ids: ['b2'], legacy_parcel_ids: [] },
    { id: 'l3', code: 'TC-OLD-003', weight_kg: 5, batch_ids: [], legacy_parcel_ids: ['p1', 'p2'] },
  ],
  order_lines: [
    { id: 'o1a', lot_id: 'l1', order_no: 'TC-DH-20261128-001', kind: 'WHOLESALE', recipient: 'Đại lý A', net_g: 3000 },
    { id: 'o1b', lot_id: 'l1', order_no: 'TC-DH-20261128-001', kind: 'WHOLESALE', recipient: 'Đại lý A', net_g: 2000 },
    { id: 'o2', lot_id: 'l2', order_no: 'TC-DH-20261128-002', kind: 'RETAIL', recipient: 'Khách lẻ (tea-shop)', net_g: 500 },
    { id: 'o3', lot_id: 'l3', order_no: 'TC-DH-20261120-003', kind: 'RETAIL', recipient: 'Khách lẻ (tea-shop)', net_g: 250 },
  ],
  sprays: [{ parcel_id: 'p1', product_name: 'Regent 800WG', entry_date: day('2026-11-11') }],
}

const drill = (...args: Parameters<typeof buildRecallDrill>) => buildRecallDrill(...args)!

describe('buildRecallDrill', () => {
  it('goes forward from a parcel through batches and lots to orders, without counting a line twice', () => {
    const r = drill({ kind: 'parcel', code: 'TC-A1' }, data, 4)
    expect(r.dry_run).toBe(true)
    expect(r.blast_radius.batch_codes).toEqual(['TC-MS-1'])
    expect(r.blast_radius.lot_codes).toEqual(['TC-CHE-A3-001', 'TC-OLD-003'])
    expect(r.blast_radius.ticket_count).toBe(2) // t1 and the unbatched t4; t2 is another parcel
    expect(r.blast_radius.affected_orders).toEqual([
      { order_no: 'TC-DH-20261120-003', kind: 'RETAIL', recipient_label: 'Khách lẻ (tea-shop)', lot_code: 'TC-OLD-003', delivered_g: 250 },
      { order_no: 'TC-DH-20261128-001', kind: 'WHOLESALE', recipient_label: 'Đại lý A', lot_code: 'TC-CHE-A3-001', delivered_g: 5000 },
    ])
    expect(r.blast_radius.remaining_stock_g).toBe(20000 - 5000 + (5000 - 250))
  })

  it('goes backward from a lot, with a legacy lot reading lot_parcels', () => {
    const modern = drill({ kind: 'lot', code: 'TC-CHE-A3-001' }, data, 4)
    expect(modern.blast_radius.parcel_codes).toEqual(['TC-A1', 'TC-A2'])
    expect(modern.blast_radius.ticket_count).toBe(2)
    const legacy = drill({ kind: 'lot', code: 'TC-OLD-003' }, data, 4)
    expect(legacy.blast_radius.parcel_codes).toEqual(['TC-A1', 'TC-A2'])
    expect(legacy.blast_radius.batch_codes).toEqual([])
  })

  it('a pesticide reaches only the parcels sprayed and the tickets weighed after the spray', () => {
    const r = drill({ kind: 'pesticide', code: 'regent 800wg' }, data, 4)
    expect(r.blast_radius.parcel_codes).toEqual(['TC-A1'])
    expect(r.blast_radius.batch_codes).toEqual([]) // t1 was weighed before the spray
    expect(r.blast_radius.ticket_count).toBe(1) // only the unbatched t4
  })

  it('a batch root shows its parcels and its lots', () => {
    const r = drill({ kind: 'batch', code: 'TC-MS-2' }, data, 4)
    expect(r.blast_radius.parcel_codes).toEqual(['TC-B1'])
    expect(r.blast_radius.lot_codes).toEqual(['TC-CHE-B-002'])
  })

  it('stops at the depth cap and survives a cycle', () => {
    const shallow = drill({ kind: 'parcel', code: 'TC-A1' }, data, 1)
    expect(shallow.blast_radius.lot_codes).toEqual(['TC-OLD-003']) // legacy lot is one hop; batch is one hop
    expect(shallow.blast_radius.affected_orders).toEqual([])
    const cyclic: LineageData = { ...data, lots: [{ ...data.lots[0], batch_ids: ['b1', 'b1'], legacy_parcel_ids: ['p1', 'p1'] }] }
    expect(() => buildRecallDrill({ kind: 'lot', code: 'TC-CHE-A3-001' }, cyclic, 10)).not.toThrow()
  })

  it('returns null for an unknown root', () => {
    expect(buildRecallDrill({ kind: 'lot', code: 'NOPE' }, data, 4)).toBeNull()
  })

  it('stays under a second on a large cooperative', () => {
    const n = 5000
    const big: LineageData = {
      parcels: Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, code: `P${i}` })),
      tickets: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, parcel_id: `p${i % 200}`, batch_id: `b${i % 100}`, weighed_at: day('2026-11-10') })),
      batches: Array.from({ length: 100 }, (_, i) => ({ id: `b${i}`, code: `B${i}` })),
      lots: Array.from({ length: 100 }, (_, i) => ({ id: `l${i}`, code: `L${i}`, weight_kg: 10, batch_ids: [`b${i}`], legacy_parcel_ids: [] })),
      order_lines: Array.from({ length: 1000 }, (_, i) => ({ id: `o${i}`, lot_id: `l${i % 100}`, order_no: `O${i}`, kind: 'RETAIL' as const, recipient: 'x', net_g: 100 })),
      sprays: [],
    }
    const r = drill({ kind: 'parcel', code: 'P0' }, big, 4)
    expect(r.elapsed_ms).toBeLessThan(1000)
  })
})

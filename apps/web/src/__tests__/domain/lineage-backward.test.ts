// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { buildBackwardTrace, countProofs, type BackwardData, type TraceNode } from '@/domain/lineage/backward-trace'

const day = (d: string) => new Date(`${d}T03:00:00Z`)
const proof = (n: string) => ({ event_id: n, hash: n.repeat(64).slice(0, 64) })

const data: BackwardData = {
  lot: { id: 'l1', code: 'TC-L1', batch_ids: ['b1'], legacy_links: [] },
  batches: [{ id: 'b1', code: 'TC-MS-1' }],
  tickets: [
    { id: 't1', ticket_no: 'TC-PC-1', parcel_id: 'p1', batch_id: 'b1', cycle_id: 'c1', weighed_at: day('2026-11-10') },
    { id: 't2', ticket_no: 'TC-PC-2', parcel_id: 'p1', batch_id: 'b1', cycle_id: 'c1', weighed_at: day('2026-11-11') },
    { id: 't3', ticket_no: 'TC-PC-3', parcel_id: 'p2', batch_id: 'b1', cycle_id: null, weighed_at: day('2026-11-11') },
  ],
  parcels: [{ id: 'p1', code: 'TC-A1' }, { id: 'p2', code: 'TC-A2' }],
  cycles: [{ id: 'c1', parcel_id: 'p1', season: 'Lứa 1/2026' }],
  entries: [
    { id: 'e1', parcel_id: 'p1', cycle_id: 'c1', entry_date: day('2026-11-01'), activity_type: 'Spraying', activities: [{ detail: 'Phun', product_name: 'Regent', safe_harvest_date: day('2026-11-08') }] },
    { id: 'e2', parcel_id: 'p2', cycle_id: null, entry_date: day('2026-11-02'), activity_type: 'Weeding', activities: [] },
    { id: 'e3', parcel_id: 'p1', cycle_id: 'other', entry_date: day('2026-11-03'), activity_type: 'Weeding', activities: [] },
  ],
  proofs: { 'lots:l1': proof('a'), 'processing_batches:b1': proof('b'), 'fresh_leaf_tickets:t1': proof('c'), 'parcel_crop_cycles:c1': proof('d'), 'journal_entries:e1': proof('e') },
}
const find = (n: TraceNode, kind: string, out: TraceNode[] = []): TraceNode[] => { if (n.kind === kind) out.push(n); n.children.forEach(c => find(c, kind, out)); return out }

describe('buildBackwardTrace', () => {
  it('walks lot -> batch -> ticket -> cycle -> entry and carries each audit proof', () => {
    const t = buildBackwardTrace(data, 4)
    expect(t.root).toMatchObject({ kind: 'lot', code: 'TC-L1', proof: proof('a') })
    const batch = t.root.children[0]
    expect(batch).toMatchObject({ kind: 'batch', code: 'TC-MS-1', proof: proof('b') })
    expect(batch.children.map(c => c.code)).toEqual(['TC-PC-1', 'TC-PC-2', 'TC-PC-3'])
    const cycle = batch.children[0].children[0]
    expect(cycle).toMatchObject({ kind: 'cycle', label: 'Thửa TC-A1 · Lứa 1/2026', proof: proof('d') })
    expect(cycle.children).toHaveLength(1) // e3 belongs to another cycle
    expect(cycle.children[0]).toMatchObject({ kind: 'entry', id: 'e1', proof: proof('e') })
    expect(cycle.children[0].detail).toContain('Regent')
  })

  it('lists a shared cycle once and counts every node once', () => {
    const t = buildBackwardTrace(data, 4)
    const cycles = find(t.root, 'cycle').filter(c => c.id === 'c1')
    expect(cycles).toHaveLength(2) // under t1 and t2
    expect(cycles[0].children).toHaveLength(1)
    expect(cycles[1].children).toHaveLength(0)
    expect(cycles[1].shared).toBe(true)
    // lot, batch, 3 tickets, cycle c1, parcel p2 (no cycle), entries e1 and e2 = 9 distinct nodes; 5 have proofs
    expect(countProofs(t.root)).toEqual({ with_proof: 5, total: 9 })
  })

  it('traces a legacy lot straight from its parcels', () => {
    const legacy: BackwardData = { ...data, lot: { id: 'l9', code: 'OLD', batch_ids: [], legacy_links: [{ parcel_id: 'p1', cycle_id: 'c1' }] }, batches: [], tickets: [], proofs: {} }
    const t = buildBackwardTrace(legacy, 4)
    expect(t.root.children.map(c => c.kind)).toEqual(['cycle'])
    expect(t.root.children[0].children.map(c => c.id)).toEqual(['e1'])
    expect(countProofs(t.root)).toEqual({ with_proof: 0, total: 3 })
  })

  it('ignores legacy parcels when the lot has batches', () => {
    const both: BackwardData = { ...data, lot: { ...data.lot, legacy_links: [{ parcel_id: 'p1', cycle_id: 'c1' }] } }
    expect(buildBackwardTrace(both, 4).root.children.map(c => c.kind)).toEqual(['batch'])
  })

  it('stops at the depth cap and says so', () => {
    const t = buildBackwardTrace(data, 2)
    expect(find(t.root, 'ticket')).toHaveLength(3)
    expect(find(t.root, 'cycle')).toHaveLength(0)
    expect(t.truncated).toBe(true)
    expect(buildBackwardTrace(data, 4).truncated).toBe(false)
  })
})

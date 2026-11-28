// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

export type TraceKind = 'lot' | 'batch' | 'ticket' | 'cycle' | 'entry'
export interface AuditProof { event_id: string; hash: string }

export interface TraceNode {
  kind: TraceKind
  id: string
  code: string
  label: string
  detail?: string
  /** SHA-256 of the latest audit row for this record, null when the chain has none. */
  proof: AuditProof | null
  /** A cycle already listed under an earlier ticket: its entries appear only once. */
  shared?: boolean
  children: TraceNode[]
}

export interface BackwardTrace {
  lot_code: string
  elapsed_ms: number
  truncated: boolean
  root: TraceNode
}

/** Everything the walk reads, already scoped to one cooperative. Proofs are keyed `${audit table}:${row id}`. */
export interface BackwardData {
  lot: { id: string; code: string; batch_ids: string[]; legacy_links: { parcel_id: string; cycle_id: string | null }[] }
  batches: { id: string; code: string }[]
  /** VALID tickets only. */
  tickets: { id: string; ticket_no: string; parcel_id: string; batch_id: string | null; cycle_id: string | null; weighed_at: Date }[]
  parcels: { id: string; code: string }[]
  cycles: { id: string; parcel_id: string; season: string | null }[]
  entries: { id: string; parcel_id: string; cycle_id: string | null; entry_date: Date; activity_type: string; activities: { detail: string; product_name: string | null; safe_harvest_date: Date | null }[] }[]
  proofs: Record<string, AuditProof>
}

/** The audit tables behind each node kind; a cycle-less parcel is proven by its own row. */
export const PROOF_TABLE = { lot: 'lots', batch: 'processing_batches', ticket: 'fresh_leaf_tickets', cycle: 'parcel_crop_cycles', parcel: 'parcels', entry: 'journal_entries' } as const

export const BACKWARD_MAX_DEPTH = 4
export const MAX_ENTRIES_PER_CYCLE = 50

const dayText = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Pure and read only: lot -> processing batches -> fresh leaf tickets -> crop cycle (with its parcel) -> journal entries,
 * at most `maxDepth` hops. A lot with batches ignores its legacy lot_parcels; a lot without batches goes straight to
 * parcel and cycle. A cycle reached by several tickets lists its entries only under the first.
 */
export function buildBackwardTrace(data: BackwardData, maxDepth: number): BackwardTrace {
  const started = performance.now()
  const parcelCode = new Map(data.parcels.map(p => [p.id, p.code]))
  const cycleBy = new Map(data.cycles.map(c => [c.id, c]))
  const proofOf = (table: keyof typeof PROOF_TABLE, id: string) => data.proofs[`${PROOF_TABLE[table]}:${id}`] ?? null
  let truncated = false

  const entryNode = (e: BackwardData['entries'][number]): TraceNode => ({
    kind: 'entry', id: e.id, code: dayText(e.entry_date), label: e.activity_type,
    detail: e.activities.map(a => [a.detail, a.product_name, a.safe_harvest_date ? `hết cách ly ${dayText(a.safe_harvest_date)}` : null].filter(Boolean).join(' · ')).filter(Boolean).join('; ') || undefined,
    proof: proofOf('entry', e.id), children: [],
  })

  const listed = new Set<string>()
  const cycleNode = (parcelId: string, cycleId: string | null, depth: number): TraceNode => {
    const cycle = cycleId ? cycleBy.get(cycleId) : undefined
    const code = parcelCode.get(parcelId) ?? parcelId
    const id = cycle ? cycle.id : parcelId
    const node: TraceNode = {
      kind: 'cycle', id, code,
      label: `Thửa ${code} · ${cycle ? (cycle.season ?? 'chưa đặt tên lứa') : 'chưa có lứa'}`,
      proof: cycle ? proofOf('cycle', cycle.id) : proofOf('parcel', parcelId), children: [],
    }
    if (listed.has(id)) return { ...node, shared: true }
    listed.add(id)
    const entries = data.entries.filter(e => e.parcel_id === parcelId && e.cycle_id === (cycle ? cycle.id : null)).sort((a, b) => a.entry_date.getTime() - b.entry_date.getTime())
    if (depth >= maxDepth) { if (entries.length) truncated = true; return node }
    node.children = entries.slice(-MAX_ENTRIES_PER_CYCLE).map(entryNode)
    if (entries.length > MAX_ENTRIES_PER_CYCLE) { truncated = true; node.detail = `Hiển thị ${MAX_ENTRIES_PER_CYCLE}/${entries.length} nhật ký gần nhất` }
    return node
  }

  const lot = data.lot
  const root: TraceNode = { kind: 'lot', id: lot.id, code: lot.code, label: 'Lô', proof: proofOf('lot', lot.id), children: [] }
  const batches = data.batches.filter(b => lot.batch_ids.includes(b.id))

  if (batches.length === 0) {
    // Legacy lot: lot_parcels are the only parents.
    if (maxDepth < 1) truncated = lot.legacy_links.length > 0
    else root.children = lot.legacy_links.map(l => cycleNode(l.parcel_id, l.cycle_id, 1))
  } else if (maxDepth < 1) {
    truncated = true
  } else {
    root.children = batches.map(b => {
      const node: TraceNode = { kind: 'batch', id: b.id, code: b.code, label: 'Mẻ sao', proof: proofOf('batch', b.id), children: [] }
      const tickets = data.tickets.filter(t => t.batch_id === b.id).sort((a, z) => a.weighed_at.getTime() - z.weighed_at.getTime())
      if (maxDepth < 2) { truncated = truncated || tickets.length > 0; return node }
      node.children = tickets.map(t => {
        const ticket: TraceNode = { kind: 'ticket', id: t.id, code: t.ticket_no, label: `Phiếu cân ${dayText(t.weighed_at)}`, proof: proofOf('ticket', t.id), children: [] }
        if (maxDepth < 3) truncated = true
        else ticket.children = [cycleNode(t.parcel_id, t.cycle_id, 3)]
        return ticket
      })
      return node
    })
  }
  return { lot_code: lot.code, elapsed_ms: Math.round(performance.now() - started), truncated, root }
}

/** Distinct nodes and how many of them carry an audit proof. */
export function countProofs(root: TraceNode): { with_proof: number; total: number } {
  const seen = new Map<string, boolean>()
  const walk = (n: TraceNode) => { seen.set(`${n.kind}:${n.id}`, n.proof !== null); n.children.forEach(walk) }
  walk(root)
  return { with_proof: Array.from(seen.values()).filter(Boolean).length, total: seen.size }
}

// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

export type LineageRootKind = 'parcel' | 'pesticide' | 'batch' | 'lot'
export type LineageNodeKind = LineageRootKind | 'order'

export interface LineageNode { id: string; kind: LineageNodeKind; code: string }
export interface LineageEdge { from: string; to: string }

/** Everything the traversal reads, already scoped to one cooperative. Retail names arrive masked when the caller may not see them. */
export interface LineageData {
  parcels: { id: string; code: string }[]
  /** VALID tickets only. */
  tickets: { id: string; parcel_id: string; batch_id: string | null; weighed_at: Date }[]
  batches: { id: string; code: string }[]
  lots: { id: string; code: string; weight_kg: number | null; batch_ids: string[]; legacy_parcel_ids: string[] }[]
  /** CONFIRMED orders only. */
  order_lines: { id: string; lot_id: string; order_no: string; kind: 'WHOLESALE' | 'RETAIL'; recipient: string; net_g: number }[]
  sprays: { parcel_id: string; product_name: string; entry_date: Date }[]
}

export interface AffectedOrder {
  order_no: string
  kind: 'WHOLESALE' | 'RETAIL'
  recipient_label: string
  lot_code: string
  delivered_g: number
}

export interface RecallDrillReport {
  dry_run: true
  root: { kind: LineageRootKind; code: string }
  elapsed_ms: number
  nodes: LineageNode[]
  edges: LineageEdge[]
  blast_radius: {
    parcel_codes: string[]
    ticket_count: number
    batch_codes: string[]
    lot_codes: string[]
    affected_orders: AffectedOrder[]
    remaining_stock_g: number
  }
}

export const DEFAULT_MAX_DEPTH = 4

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Pure and read only: walks the graph forward and backward from the root, one hop per level, at most `maxDepth`
 * hops. A visited set stops cycles. A lot built from batches ignores its legacy lot_parcels, so a parcel is never
 * reached twice for one lot, and every order line is counted once. Returns null when the root does not exist.
 */
export function buildRecallDrill(root: { kind: LineageRootKind; code: string }, data: LineageData, maxDepth: number): RecallDrillReport | null {
  const started = performance.now()
  const parcelBy = new Map(data.parcels.map(p => [p.id, p]))
  const batchBy = new Map(data.batches.map(b => [b.id, b]))
  const lotBy = new Map(data.lots.map(l => [l.id, l]))

  // The pesticide root keeps only tickets weighed on or after the first spray of that product on the parcel.
  const sprayedFrom = new Map<string, Date>()
  const product = root.code.trim().toLowerCase()
  if (root.kind === 'pesticide') {
    for (const s of data.sprays) {
      if (s.product_name.trim().toLowerCase() !== product) continue
      const seen = sprayedFrom.get(s.parcel_id)
      if (!seen || s.entry_date < seen) sprayedFrom.set(s.parcel_id, s.entry_date)
    }
  }
  const tickets = root.kind === 'pesticide'
    ? data.tickets.filter(t => { const from = sprayedFrom.get(t.parcel_id); return from !== undefined && t.weighed_at >= from })
    : data.tickets

  // Directed edges, deduplicated by key: pesticide -> parcel -> batch -> lot -> order, and parcel -> legacy lot.
  const out = new Map<string, Set<string>>()
  const into = new Map<string, Set<string>>()
  const link = (from: string, to: string) => {
    if (!out.has(from)) out.set(from, new Set())
    if (!into.has(to)) into.set(to, new Set())
    out.get(from)!.add(to)
    into.get(to)!.add(from)
  }
  for (const t of tickets) if (t.batch_id && batchBy.has(t.batch_id) && parcelBy.has(t.parcel_id)) link(`parcel:${t.parcel_id}`, `batch:${t.batch_id}`)
  for (const l of data.lots) {
    const batchIds = l.batch_ids.filter(id => batchBy.has(id))
    for (const id of batchIds) link(`batch:${id}`, `lot:${l.id}`)
    // Legacy lot: no batch sources, so the lot_parcels are its only parents.
    if (batchIds.length === 0) for (const id of l.legacy_parcel_ids) if (parcelBy.has(id)) link(`parcel:${id}`, `lot:${l.id}`)
  }
  for (const line of data.order_lines) if (lotBy.has(line.lot_id)) link(`lot:${line.lot_id}`, `order:${line.order_no}`)
  Array.from(sprayedFrom.keys()).forEach(id => link(`pesticide:${product}`, `parcel:${id}`))

  const rootId = rootNodeId(root, data, product, sprayedFrom)
  if (!rootId) return null

  const reach = (start: string, edges: Map<string, Set<string>>) => {
    const seen = new Set<string>([start])
    let frontier = [start]
    for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
      const next: string[] = []
      for (const id of frontier) Array.from(edges.get(id) ?? []).forEach(n => { if (!seen.has(n)) { seen.add(n); next.push(n) } })
      frontier = next
    }
    return seen
  }
  const members = new Set(Array.from(reach(rootId, out)).concat(Array.from(reach(rootId, into))))
  const idsOf = (kind: string) => Array.from(members).filter(m => m.startsWith(`${kind}:`)).map(m => m.slice(kind.length + 1))

  const parcelIds = new Set(idsOf('parcel'))
  const batchIds = new Set(idsOf('batch'))
  const lotIds = new Set(idsOf('lot'))
  const rootIsParcel = root.kind === 'parcel' || root.kind === 'pesticide'
  const ticketCount = tickets.filter(t => parcelIds.has(t.parcel_id) && (t.batch_id ? batchIds.has(t.batch_id) : rootIsParcel)).length

  const deliveredByLot = new Map<string, number>()
  const orders = new Map<string, AffectedOrder>()
  for (const line of data.order_lines) {
    deliveredByLot.set(line.lot_id, (deliveredByLot.get(line.lot_id) ?? 0) + line.net_g)
    if (!lotIds.has(line.lot_id) || !members.has(`order:${line.order_no}`)) continue
    const key = `${line.order_no}|${line.lot_id}`
    const seen = orders.get(key)
    if (seen) seen.delivered_g += line.net_g
    else orders.set(key, { order_no: line.order_no, kind: line.kind, recipient_label: line.recipient, lot_code: lotBy.get(line.lot_id)!.code, delivered_g: line.net_g })
  }
  const remaining = Array.from(lotIds).reduce((sum, id) => sum + Math.max(0, Math.round((lotBy.get(id)!.weight_kg ?? 0) * 1000) - (deliveredByLot.get(id) ?? 0)), 0)

  const label = (id: string): LineageNode => {
    const [kind, key] = [id.slice(0, id.indexOf(':')) as LineageNodeKind, id.slice(id.indexOf(':') + 1)]
    const code = kind === 'parcel' ? parcelBy.get(key)!.code : kind === 'batch' ? batchBy.get(key)!.code : kind === 'lot' ? lotBy.get(key)!.code : key
    return { id, kind, code }
  }
  const edges: LineageEdge[] = []
  out.forEach((tos, from) => { if (members.has(from)) tos.forEach(to => { if (members.has(to)) edges.push({ from, to }) }) })

  return {
    dry_run: true,
    root,
    elapsed_ms: Math.round(performance.now() - started),
    nodes: Array.from(members).map(label).sort((a, b) => byText(a.kind, b.kind) || byText(a.code, b.code)),
    edges,
    blast_radius: {
      parcel_codes: Array.from(parcelIds).map(id => parcelBy.get(id)!.code).sort(byText),
      ticket_count: ticketCount,
      batch_codes: Array.from(batchIds).map(id => batchBy.get(id)!.code).sort(byText),
      lot_codes: Array.from(lotIds).map(id => lotBy.get(id)!.code).sort(byText),
      affected_orders: Array.from(orders.values()).sort((a, b) => byText(a.order_no, b.order_no) || byText(a.lot_code, b.lot_code)),
      remaining_stock_g: remaining,
    },
  }
}

function rootNodeId(root: { kind: LineageRootKind; code: string }, data: LineageData, product: string, sprayed: Map<string, Date>): string | null {
  if (root.kind === 'parcel') { const p = data.parcels.find(x => x.code === root.code); return p ? `parcel:${p.id}` : null }
  if (root.kind === 'batch') { const b = data.batches.find(x => x.code === root.code); return b ? `batch:${b.id}` : null }
  if (root.kind === 'lot') { const l = data.lots.find(x => x.code === root.code); return l ? `lot:${l.id}` : null }
  return sprayed.size > 0 ? `pesticide:${product}` : null
}

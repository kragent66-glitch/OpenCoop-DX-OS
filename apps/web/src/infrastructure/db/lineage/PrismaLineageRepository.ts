// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '@/infrastructure/db/prisma.client'
import { WITHDRAWAL_EXCLUDED_STATUSES } from '@/domain/journal/withdrawal-status'
import type { LineageData } from '@/domain/lineage/lineage-graph'
import { PROOF_TABLE, type AuditProof, type BackwardData } from '@/domain/lineage/backward-trace'
import type { LineageReader } from '@/application/lineage/LineageRecallUseCase'

/** Read only. Every query is scoped to one cooperative; nothing here writes. */
export class PrismaLineageRepository implements LineageReader {
  async load(htxProfileId: string): Promise<LineageData> {
    const [parcels, tickets, batches, lots, lines, sprays] = await prisma.$transaction([
      prisma.parcel.findMany({ where: { household: { htx_profile_id: htxProfileId } }, select: { id: true, parcel_code: true } }),
      prisma.freshLeafTicket.findMany({ where: { htx_profile_id: htxProfileId, status: 'VALID' }, select: { id: true, parcel_id: true, processing_batch_id: true, weighed_at: true } }),
      prisma.processingBatch.findMany({ where: { htx_profile_id: htxProfileId }, select: { id: true, batch_code: true } }),
      prisma.lot.findMany({
        where: { htx_profile_id: htxProfileId },
        select: {
          id: true, lot_code: true, actual_weight_kg: true, estimated_weight_kg: true,
          batch_sources: { select: { output: { select: { batch_id: true } } } },
          lot_parcels: { select: { parcel_id: true } },
        },
      }),
      prisma.salesOrderLine.findMany({
        where: { order: { htx_profile_id: htxProfileId, status: 'CONFIRMED' } },
        select: { id: true, lot_id: true, net_g: true, order: { select: { order_no: true, kind: true, customer_name: true, partner: { select: { name: true } } } } },
      }),
      prisma.journalActivity.findMany({
        where: { product_name: { not: null }, journal_entry: { status: { notIn: [...WITHDRAWAL_EXCLUDED_STATUSES] }, parcel: { household: { htx_profile_id: htxProfileId } } } },
        select: { product_name: true, journal_entry: { select: { parcel_id: true, entry_date: true } } },
      }),
    ])
    return {
      parcels: parcels.map(p => ({ id: p.id, code: p.parcel_code })),
      tickets: tickets.map(t => ({ id: t.id, parcel_id: t.parcel_id, batch_id: t.processing_batch_id, weighed_at: t.weighed_at })),
      batches: batches.map(b => ({ id: b.id, code: b.batch_code })),
      lots: lots.map(l => ({
        id: l.id,
        code: l.lot_code,
        weight_kg: l.actual_weight_kg ?? l.estimated_weight_kg,
        batch_ids: l.batch_sources.map(s => s.output.batch_id),
        legacy_parcel_ids: l.lot_parcels.map(p => p.parcel_id),
      })),
      order_lines: lines.map(l => ({
        id: l.id,
        lot_id: l.lot_id,
        order_no: l.order.order_no,
        kind: l.order.kind,
        recipient: (l.order.kind === 'WHOLESALE' ? l.order.partner?.name : l.order.customer_name) ?? 'Khách lẻ',
        net_g: l.net_g,
      })),
      sprays: sprays.map(s => ({ parcel_id: s.journal_entry.parcel_id, product_name: s.product_name as string, entry_date: s.journal_entry.entry_date })),
    }
  }

  /**
   * Backward trace of one lot: one batched read per level (lot, then batches and tickets, then parcels, cycles and
   * journal entries together, then the audit proofs), every one scoped to the cooperative. Null when the lot is not theirs.
   */
  async loadBackward(htxProfileId: string, lotCode: string): Promise<BackwardData | null> {
    const lot = await prisma.lot.findFirst({
      where: { lot_code: lotCode, htx_profile_id: htxProfileId },
      select: { id: true, lot_code: true, batch_sources: { select: { output: { select: { batch_id: true } } } }, lot_parcels: { select: { parcel_id: true, cycle_id: true } } },
    })
    if (!lot) return null
    const batchIds = Array.from(new Set(lot.batch_sources.map(s => s.output.batch_id)))
    const [batches, tickets] = batchIds.length === 0 ? [[], []] : await Promise.all([
      prisma.processingBatch.findMany({ where: { htx_profile_id: htxProfileId, id: { in: batchIds } }, select: { id: true, batch_code: true } }),
      prisma.freshLeafTicket.findMany({
        where: { htx_profile_id: htxProfileId, status: 'VALID', processing_batch_id: { in: batchIds } },
        select: { id: true, ticket_no: true, parcel_id: true, processing_batch_id: true, cycle_id: true, weighed_at: true },
      }),
    ])
    // A lot with batches ignores its legacy lot_parcels, like the recall drill.
    const links = batchIds.length === 0 ? lot.lot_parcels.map(l => ({ parcel_id: l.parcel_id, cycle_id: l.cycle_id })) : tickets.map(t => ({ parcel_id: t.parcel_id, cycle_id: t.cycle_id }))
    const parcelIds = Array.from(new Set(links.map(l => l.parcel_id)))
    const cycleIds = Array.from(new Set(links.flatMap(l => (l.cycle_id ? [l.cycle_id] : []))))
    const noCycleParcelIds = Array.from(new Set(links.filter(l => !l.cycle_id).map(l => l.parcel_id)))
    const scope = { household: { htx_profile_id: htxProfileId } }
    const [parcels, cycles, entries] = parcelIds.length === 0 ? [[], [], []] : await Promise.all([
      prisma.parcel.findMany({ where: { ...scope, id: { in: parcelIds } }, select: { id: true, parcel_code: true } }),
      prisma.parcelCropCycle.findMany({ where: { parcel: scope, id: { in: cycleIds } }, select: { id: true, parcel_id: true, season: true } }),
      prisma.journalEntry.findMany({
        where: { parcel: scope, status: { notIn: [...WITHDRAWAL_EXCLUDED_STATUSES] }, OR: [{ cycle_id: { in: cycleIds } }, { cycle_id: null, parcel_id: { in: noCycleParcelIds } }] },
        select: { id: true, parcel_id: true, cycle_id: true, entry_date: true, activity_type: true, activities: { select: { activity_detail: true, product_name: true, safe_harvest_date: true } } },
      }),
    ])
    const proofIds: Record<string, string[]> = {
      [PROOF_TABLE.lot]: [lot.id],
      [PROOF_TABLE.batch]: batches.map(b => b.id),
      [PROOF_TABLE.ticket]: tickets.map(t => t.id),
      [PROOF_TABLE.cycle]: cycles.map(c => c.id),
      [PROOF_TABLE.parcel]: noCycleParcelIds,
      [PROOF_TABLE.entry]: entries.map(e => e.id),
    }
    return {
      lot: { id: lot.id, code: lot.lot_code, batch_ids: batchIds, legacy_links: lot.lot_parcels.map(l => ({ parcel_id: l.parcel_id, cycle_id: l.cycle_id })) },
      batches: batches.map(b => ({ id: b.id, code: b.batch_code })),
      tickets: tickets.map(t => ({ id: t.id, ticket_no: t.ticket_no, parcel_id: t.parcel_id, batch_id: t.processing_batch_id, cycle_id: t.cycle_id, weighed_at: t.weighed_at })),
      parcels: parcels.map(p => ({ id: p.id, code: p.parcel_code })),
      cycles,
      entries: entries.map(e => ({ id: e.id, parcel_id: e.parcel_id, cycle_id: e.cycle_id, entry_date: e.entry_date, activity_type: e.activity_type, activities: e.activities.map(a => ({ detail: a.activity_detail, product_name: a.product_name, safe_harvest_date: a.safe_harvest_date })) })),
      proofs: await this.auditProofs(proofIds),
    }
  }

  /** The latest audit row of each record, in one query; empty when the audit schema is not installed (a bare dev database). */
  private async auditProofs(idsByTable: Record<string, string[]>): Promise<Record<string, AuditProof>> {
    const tables = Object.keys(idsByTable).filter(t => idsByTable[t].length > 0)
    if (tables.length === 0) return {}
    try {
      const rows = await prisma.$queryRaw<{ table_name: string; row_id: string; event_id: string; hash: string }[]>`
        SELECT DISTINCT ON (table_name, row_id) table_name, row_id, id::text AS event_id, encode(hash, 'hex') AS hash
        FROM audit.events
        WHERE table_name = ANY(${tables}) AND row_id = ANY(${tables.flatMap(t => idsByTable[t])})
        ORDER BY table_name, row_id, id DESC`
      const wanted = new Set(tables.flatMap(t => idsByTable[t].map(id => `${t}:${id}`)))
      return Object.fromEntries(rows.filter(r => wanted.has(`${r.table_name}:${r.row_id}`)).map(r => [`${r.table_name}:${r.row_id}`, { event_id: r.event_id, hash: r.hash }]))
    } catch {
      return {}
    }
  }

  async lotExists(htxProfileId: string, lotCode: string): Promise<boolean> {
    return (await prisma.lot.count({ where: { lot_code: lotCode, htx_profile_id: htxProfileId } })) > 0
  }

  /** The audit chain head, or null when the audit schema is not installed (a bare dev database). */
  async auditChainHead(): Promise<{ seq: number; hash: string } | null> {
    try {
      const rows = await prisma.$queryRaw<{ seq: bigint | null; hash: string }[]>`SELECT last_id AS seq, encode(last_hash, 'hex') AS hash FROM audit.chain_head LIMIT 1`
      const row = rows[0]
      return row && row.seq !== null ? { seq: Number(row.seq), hash: row.hash } : null
    } catch {
      return null
    }
  }
}

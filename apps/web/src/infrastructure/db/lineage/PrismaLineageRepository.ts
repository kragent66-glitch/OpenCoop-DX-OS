// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { prisma } from '@/infrastructure/db/prisma.client'
import { WITHDRAWAL_EXCLUDED_STATUSES } from '@/domain/journal/withdrawal-status'
import type { LineageData } from '@/domain/lineage/lineage-graph'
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

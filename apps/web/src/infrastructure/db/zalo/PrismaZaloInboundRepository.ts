// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import type {
  InboundMedia, ZaloInboundKind, ZaloInboundRepository, ZaloLink, ZaloLinkCodeRecord,
} from '@/domain/zalo/ports/ZaloInboundRepository'

type LinkRow = { zalo_user_id: string; user_id: string; user_name: string | null; role: string | null; htx_code: string; linked_at: Date }

const mapLink = (r: LinkRow): ZaloLink => ({
  zaloUserId: r.zalo_user_id, userId: r.user_id, userName: r.user_name, role: r.role, htxCode: r.htx_code, linkedAt: r.linked_at,
})

/** Persistence adapter for `platform.zalo_inbound`, `zalo_links` and `zalo_link_codes`. */
export class PrismaZaloInboundRepository implements ZaloInboundRepository {
  /** Every write runs in a transaction that names its actor for the audit trail. */
  private write<T>(actor: string, fn: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('dxos.actor', ${actor}, true)`
      return fn(tx)
    })
  }

  async recordInbound(row: { msgId: string; zaloUserId: string; kind: ZaloInboundKind; imageUrl: string | null }, now: Date): Promise<boolean> {
    return this.write('zalo:webhook', async (tx) => {
      await tx.$executeRaw`DELETE FROM platform.zalo_inbound WHERE received_at < ${now}::timestamptz - interval '7 days'`
      const inserted = await tx.$executeRaw`
        INSERT INTO platform.zalo_inbound (msg_id, zalo_user_id, kind, image_url, media_status, received_at)
        VALUES (${row.msgId}, ${row.zaloUserId}, ${row.kind}, ${row.imageUrl}, ${row.imageUrl ? 'pending' : 'none'}, ${now})
        ON CONFLICT (msg_id) DO NOTHING`
      return inserted > 0
    })
  }

  async forgetInbound(msgId: string): Promise<void> {
    await this.write('zalo:webhook', (tx) => tx.$executeRaw`DELETE FROM platform.zalo_inbound WHERE msg_id = ${msgId}`)
  }

  async createLinkCode(code: ZaloLinkCodeRecord & { codeHash: string; expiresAt: Date }): Promise<void> {
    await this.write(`user:${code.userId}`, (tx) => tx.$executeRaw`
      INSERT INTO platform.zalo_link_codes (code_hash, user_id, user_name, role, htx_code, expires_at)
      VALUES (${code.codeHash}, ${code.userId}, ${code.userName}, ${code.role}, ${code.htxCode}, ${code.expiresAt})`)
  }

  async consumeLinkCode(codeHash: string, now: Date): Promise<ZaloLinkCodeRecord | null> {
    const rows = await this.write('zalo:link', (tx) => tx.$queryRaw<{ user_id: string; user_name: string | null; role: string | null; htx_code: string }[]>`
      UPDATE platform.zalo_link_codes SET used_at = ${now}
      WHERE code_hash = ${codeHash} AND used_at IS NULL AND expires_at > ${now}
      RETURNING user_id, user_name, role, htx_code`)
    const r = rows[0]
    return r ? { userId: r.user_id, userName: r.user_name, role: r.role, htxCode: r.htx_code } : null
  }

  async activeLinkByZaloUser(zaloUserId: string): Promise<ZaloLink | null> {
    const rows = await prisma.$queryRaw<LinkRow[]>`
      SELECT zalo_user_id, user_id, user_name, role, htx_code, linked_at FROM platform.zalo_links
      WHERE unlinked_at IS NULL AND zalo_user_id = ${zaloUserId} LIMIT 1`
    return rows[0] ? mapLink(rows[0]) : null
  }

  async activeLinkByUser(userId: string): Promise<ZaloLink | null> {
    const rows = await prisma.$queryRaw<LinkRow[]>`
      SELECT zalo_user_id, user_id, user_name, role, htx_code, linked_at FROM platform.zalo_links
      WHERE unlinked_at IS NULL AND user_id = ${userId} LIMIT 1`
    return rows[0] ? mapLink(rows[0]) : null
  }

  async activeLinksByUsers(userIds: string[]): Promise<ZaloLink[]> {
    if (userIds.length === 0) return []
    const rows = await prisma.$queryRaw<LinkRow[]>`
      SELECT zalo_user_id, user_id, user_name, role, htx_code, linked_at FROM platform.zalo_links
      WHERE unlinked_at IS NULL AND user_id = ANY(${userIds}::text[])`
    return rows.map(mapLink)
  }

  async replaceLink(link: Omit<ZaloLink, 'linkedAt'>, now: Date): Promise<void> {
    await this.write(`user:${link.userId}`, async (tx) => {
      await tx.$executeRaw`
        UPDATE platform.zalo_links SET unlinked_at = ${now}
        WHERE unlinked_at IS NULL AND (zalo_user_id = ${link.zaloUserId} OR user_id = ${link.userId})`
      await tx.$executeRaw`
        INSERT INTO platform.zalo_links (zalo_user_id, user_id, user_name, role, htx_code, linked_at)
        VALUES (${link.zaloUserId}, ${link.userId}, ${link.userName}, ${link.role}, ${link.htxCode}, ${now})`
    })
  }

  async unlinkUser(userId: string, now: Date): Promise<number> {
    const rows = await this.write(`user:${userId}`, (tx) => tx.$queryRaw<{ id: string }[]>`
      UPDATE platform.zalo_links SET unlinked_at = ${now} WHERE unlinked_at IS NULL AND user_id = ${userId} RETURNING id::text AS id`)
    return rows.length
  }

  async leasePendingMedia(limit: number, leaseSeconds: number, now: Date): Promise<InboundMedia[]> {
    const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000)
    const rows = await this.write('zalo:relay', (tx) => tx.$queryRaw<{ msg_id: string; image_url: string; zalo_user_id: string }[]>`
      UPDATE platform.zalo_inbound SET media_status = 'leased', lease_until = ${leaseUntil}
      WHERE msg_id IN (
        SELECT msg_id FROM platform.zalo_inbound
        WHERE image_url IS NOT NULL AND (media_status = 'pending' OR (media_status = 'leased' AND lease_until < ${now}))
        ORDER BY received_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING msg_id, image_url, zalo_user_id`)
    return rows.map((r) => ({ msgId: r.msg_id, imageUrl: r.image_url, zaloUserId: r.zalo_user_id }))
  }

  async finishMedia(msgId: string, status: 'done' | 'failed'): Promise<{ zaloUserId: string } | null> {
    const rows = await this.write('zalo:relay', (tx) => tx.$queryRaw<{ zalo_user_id: string }[]>`
      UPDATE platform.zalo_inbound SET media_status = ${status}, lease_until = NULL
      WHERE msg_id = ${msgId} AND media_status = 'leased' RETURNING zalo_user_id`)
    return rows[0] ? { zaloUserId: rows[0].zalo_user_id } : null
  }
}

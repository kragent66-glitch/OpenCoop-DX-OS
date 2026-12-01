// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { InboundMedia, ZaloInboundRepository, ZaloLink, ZaloLinkCodeRecord, ZaloInboundKind } from '@/domain/zalo/ports/ZaloInboundRepository'

export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000

interface InboundRow { msgId: string; zaloUserId: string; kind: ZaloInboundKind; imageUrl: string | null; mediaStatus: string; receivedAt: Date }

/** In-memory twin of the Postgres adapter, with the same dedupe, retention and single-use rules. */
export class FakeZaloInboundRepository implements ZaloInboundRepository {
  inbound: InboundRow[] = []

  async forgetInbound(msgId: string): Promise<void> {
    this.inbound = this.inbound.filter((r) => r.msgId !== msgId)
  }
  codes = new Map<string, ZaloLinkCodeRecord & { expiresAt: Date; usedAt: Date | null }>()
  links: (ZaloLink & { unlinkedAt: Date | null })[] = []

  async recordInbound(row: { msgId: string; zaloUserId: string; kind: ZaloInboundKind; imageUrl: string | null }, now: Date): Promise<boolean> {
    this.inbound = this.inbound.filter((r) => r.receivedAt.getTime() >= now.getTime() - RETENTION_MS)
    if (this.inbound.some((r) => r.msgId === row.msgId)) return false
    this.inbound.push({ ...row, mediaStatus: row.imageUrl ? 'pending' : 'none', receivedAt: now })
    return true
  }
  async createLinkCode(c: ZaloLinkCodeRecord & { codeHash: string; expiresAt: Date }) {
    this.codes.set(c.codeHash, { ...c, usedAt: null })
  }
  async consumeLinkCode(codeHash: string, now: Date) {
    const c = this.codes.get(codeHash)
    if (!c || c.usedAt || c.expiresAt <= now) return null
    c.usedAt = now
    return { userId: c.userId, userName: c.userName, role: c.role, htxCode: c.htxCode }
  }
  async activeLinkByZaloUser(id: string) { return this.links.find((l) => !l.unlinkedAt && l.zaloUserId === id) ?? null }
  async activeLinkByUser(id: string) { return this.links.find((l) => !l.unlinkedAt && l.userId === id) ?? null }
  async replaceLink(l: Omit<ZaloLink, 'linkedAt'>, now: Date) {
    this.links.filter((x) => !x.unlinkedAt && (x.zaloUserId === l.zaloUserId || x.userId === l.userId)).forEach((x) => { x.unlinkedAt = now })
    this.links.push({ ...l, linkedAt: now, unlinkedAt: null })
  }
  async unlinkUser(userId: string, now: Date) {
    const open = this.links.filter((x) => !x.unlinkedAt && x.userId === userId)
    open.forEach((x) => { x.unlinkedAt = now })
    return open.length
  }
  async leasePendingMedia(limit: number, _leaseSeconds: number, _now: Date): Promise<InboundMedia[]> {
    const rows = this.inbound.filter((r) => r.mediaStatus === 'pending').slice(0, limit)
    rows.forEach((r) => { r.mediaStatus = 'leased' })
    return rows.map((r) => ({ msgId: r.msgId, imageUrl: r.imageUrl as string, zaloUserId: r.zaloUserId }))
  }
  async finishMedia(msgId: string, status: 'done' | 'failed') {
    const row = this.inbound.find((r) => r.msgId === msgId && r.mediaStatus === 'leased')
    if (!row) return null
    row.mediaStatus = status
    return { zaloUserId: row.zaloUserId }
  }
}

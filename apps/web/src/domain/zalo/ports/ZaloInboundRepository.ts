// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type ZaloInboundKind = 'text' | 'image'

export interface ZaloLink {
  zaloUserId: string
  userId: string
  userName: string | null
  role: string | null
  htxCode: string
  linkedAt: Date
}

export interface ZaloLinkCodeRecord {
  userId: string
  userName: string | null
  role: string | null
  htxCode: string
}

export interface InboundMedia {
  msgId: string
  imageUrl: string
  zaloUserId: string
}

/** Persistence of `platform.zalo_inbound`, `zalo_links` and `zalo_link_codes`. */
export interface ZaloInboundRepository {
  /** Deletes rows older than 7 days, then inserts; false when the msg_id is already there (a duplicate). */
  recordInbound(row: { msgId: string; zaloUserId: string; kind: ZaloInboundKind; imageUrl: string | null }, now: Date): Promise<boolean>
  /** Removes one dedupe row so a retried event is processed; absent in a repository that cannot. */
  forgetInbound?(msgId: string): Promise<void>
  createLinkCode(code: ZaloLinkCodeRecord & { codeHash: string; expiresAt: Date }): Promise<void>
  /** Marks a live, unused code used and returns who it names; null for a wrong, used or expired code. */
  consumeLinkCode(codeHash: string, now: Date): Promise<ZaloLinkCodeRecord | null>
  activeLinkByZaloUser(zaloUserId: string): Promise<ZaloLink | null>
  activeLinkByUser(userId: string): Promise<ZaloLink | null>
  /** Ends any active link of this Zalo user or this member, then writes the new one. */
  replaceLink(link: Omit<ZaloLink, 'linkedAt'>, now: Date): Promise<void>
  unlinkUser(userId: string, now: Date): Promise<number>
  /** Pending rows (and rows whose lease ended) become leased for `leaseSeconds`. */
  leasePendingMedia(limit: number, leaseSeconds: number, now: Date): Promise<InboundMedia[]>
  /** Ends a leased row; null when the row is not leased (unknown, done or expired). */
  finishMedia(msgId: string, status: 'done' | 'failed'): Promise<{ zaloUserId: string } | null>
}

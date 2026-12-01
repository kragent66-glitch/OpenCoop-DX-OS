// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { hashLinkCode, LINK_CODE_TTL_MS, newLinkCode } from '@/domain/telegram/link-code'
import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { logger } from '@/lib/logger'
import type { ZaloInboundRepository } from '@/domain/zalo/ports/ZaloInboundRepository'

export interface ZaloLinkActor {
  userId: string
  userName: string | null
  role: string
  htxCode: string
}

/** One-time codes (96 bit, the Telegram generator) that tie a Zalo user to a member. Only the hash is stored. */
export class ZaloLinkService {
  constructor(
    private readonly repo: ZaloInboundRepository,
    private readonly now: () => Date = () => new Date(),
    /** Erases the raw chat messages of the member when the link goes (summaries stay). */
    private readonly sessions?: Pick<ChatSessionService, 'eraseForUser'>
  ) {}

  async createUserCode(actor: ZaloLinkActor): Promise<{ code: string; expiresAt: Date }> {
    const code = newLinkCode()
    const expiresAt = new Date(this.now().getTime() + LINK_CODE_TTL_MS)
    await this.repo.createLinkCode({ codeHash: hashLinkCode(code), expiresAt, userId: actor.userId, userName: actor.userName, role: actor.role, htxCode: actor.htxCode })
    return { code, expiresAt }
  }

  async status(userId: string): Promise<{ linked: boolean; linked_at: string | null }> {
    const link = await this.repo.activeLinkByUser(userId)
    return { linked: Boolean(link), linked_at: link ? link.linkedAt.toISOString() : null }
  }

  async unlink(userId: string): Promise<boolean> {
    const removed = (await this.repo.unlinkUser(userId, this.now())) > 0
    await this.sessions?.eraseForUser('zalo', { userId }).catch((err) => logger.error('Zalo: could not erase the chat messages of an unlinked member', { err }))
    return removed
  }
}

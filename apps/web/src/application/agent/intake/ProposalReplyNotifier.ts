// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Proposal } from '@/domain/agent/proposal'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { REPLY_TEXT } from './reply-text'

export type ReplyOutcome = 'executed' | 'rejected' | 'failed' | 'stale' | 'expired'

export interface ProposalReplyDeps {
  links: Pick<TelegramRepository, 'activeUserLinkByUser' | 'enqueue'>
  /** The Zalo side: the active link of a member and the reply queue. Absent: a Zalo draft is answered in the app. */
  zalo?: {
    activeLinkByUser(userId: string): Promise<{ zaloUserId: string; htxCode: string } | null>
    enqueue(rows: { htxCode: string; zaloUserId: string; kind: 'result'; text: string }[]): Promise<void>
  }
  /** An in-app notification to one person: the fallback when the sender has no active link on the reply channel. */
  inApp(userId: string, htxCode: string, title: string, body: string): Promise<void>
}

const IN_APP_TITLE = 'Đề xuất của bạn đã có kết quả'

/** Tells the sender of a user draft how it ended. Never for an agent proposal; the caller never asks for an auto-run. */
export class ProposalReplyNotifier {
  constructor(private readonly deps: ProposalReplyDeps) {}

  async notify(proposal: Proposal, outcome: ReplyOutcome, detailVi = ''): Promise<void> {
    // A draft from MCP or the web has no channel to answer on; the in-app notice is only for a link that is gone.
    if (proposal.origin !== 'user' || !proposal.requestedBy || !proposal.replyChannel) return
    const text = outcome === 'expired' ? REPLY_TEXT.expired() : REPLY_TEXT[outcome](detailVi)
    if (proposal.replyChannel === 'telegram') {
      const link = await this.deps.links.activeUserLinkByUser(proposal.requestedBy)
      if (link && link.htxCode === proposal.htxCode) {
        await this.deps.links.enqueue([{ htxCode: proposal.htxCode, chatId: link.chatId, op: 'send', text, purpose: 'reply' }])
        return
      }
    }
    if (proposal.replyChannel === 'zalo' && this.deps.zalo) {
      const link = await this.deps.zalo.activeLinkByUser(proposal.requestedBy)
      if (link && link.htxCode === proposal.htxCode) {
        await this.deps.zalo.enqueue([{ htxCode: proposal.htxCode, zaloUserId: link.zaloUserId, kind: 'result', text }])
        return
      }
    }
    await this.deps.inApp(proposal.requestedBy, proposal.htxCode, IN_APP_TITLE, text)
  }
}

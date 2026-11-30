// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Proposal } from '@/domain/agent/proposal'
import type { TelegramRepository } from '@/domain/telegram/ports/TelegramRepository'
import { REPLY_TEXT } from './reply-text'

export type ReplyOutcome = 'executed' | 'rejected' | 'failed' | 'stale' | 'expired'

export interface ProposalReplyDeps {
  links: Pick<TelegramRepository, 'activeUserLinkByUser' | 'enqueue'>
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
    // shortcut: Zalo has no outbox until the two-way Zalo task, so a Zalo draft is answered in the app for now.
    if (proposal.replyChannel === 'telegram') {
      const link = await this.deps.links.activeUserLinkByUser(proposal.requestedBy)
      if (link && link.htxCode === proposal.htxCode) {
        await this.deps.links.enqueue([{ htxCode: proposal.htxCode, chatId: link.chatId, op: 'send', text, purpose: 'reply' }])
        return
      }
    }
    await this.deps.inApp(proposal.requestedBy, proposal.htxCode, IN_APP_TITLE, text)
  }
}

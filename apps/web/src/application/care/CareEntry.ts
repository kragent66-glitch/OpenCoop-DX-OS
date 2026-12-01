// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'

export type CareChannel = 'telegram' | 'zalo'

/** The deep link of Telegram is `/start shop_<HTX>`; the Zalo first message is `mua <HTX>`. */
export const CARE_START_RE = /^shop_([A-Za-z0-9_-]{1,20})$/i
export const CARE_ZALO_RE = /^mua\s+([A-Za-z0-9_-]{1,20})$/i
const HTX_CODE_RE = /^[A-Z0-9_-]{1,20}$/

export interface CareEntryDeps {
  /** The cooperative's name; null when it does not exist. */
  nameOf(htxCode: string): Promise<string | null>
  enabled(htxCode: string): Promise<boolean>
  sessions: Pick<ChatSessionService, 'openCareSession' | 'findLiveCareSession' | 'recordCustomerMessage'>
  enqueueReply(htxCode: string, sessionId: string, text: string): Promise<string | null>
}

/** How an unlinked customer enters a cooperative's care chat and how their later messages are routed (spec 2.1); same for both channels. */
export class CareEntry {
  constructor(private readonly deps: CareEntryDeps) {}

  /** Opens or resumes the customer's sales session in the cooperative; null (nothing opened) when it is unknown or has care off. */
  async start(channel: CareChannel, htxInput: string, externalUserId: string): Promise<{ htxCode: string; text: string } | null> {
    const htxCode = htxInput.trim().toUpperCase()
    if (!HTX_CODE_RE.test(htxCode)) return null
    const name = await this.deps.nameOf(htxCode)
    if (!name || !(await this.deps.enabled(htxCode))) return null
    const session = await this.deps.sessions.openCareSession(htxCode, channel, externalUserId)
    const text =
      session.status === 'handed_off'
        ? `Bạn đang trò chuyện với nhân viên ${name}. Nhân viên sẽ trả lời bạn sớm, bạn cứ nhắn thêm ở đây.`
        : `Xin chào! Bạn đang trò chuyện với ${name}. Bạn cần hỏi gì về sản phẩm, giá hay nguồn gốc chè của HTX?`
    return { htxCode, text }
  }

  /** True when the sender has a live session and the message went into it; the AI is asked only while the session is open. */
  async route(channel: CareChannel, externalUserId: string, text: string): Promise<boolean> {
    const session = await this.deps.sessions.findLiveCareSession(channel, externalUserId)
    if (!session) return false
    await this.deps.sessions.recordCustomerMessage(session, text)
    if (session.status === 'open') await this.deps.enqueueReply(session.htxCode, session.id, text)
    return true
  }
}

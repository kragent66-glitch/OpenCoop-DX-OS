// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ChatSessionService } from '@/application/agent/session/ChatSessionService'

export type CareChannel = 'telegram' | 'zalo'

/** The deep link of Telegram is `/start shop_<HTX>`; the Zalo first message is `mua <HTX>`. */
export const CARE_START_RE = /^shop_([A-Za-z0-9_-]{1,20})$/i
export const CARE_ZALO_RE = /^mua\s+([A-Za-z0-9_-]{1,20})$/i
const HTX_CODE_RE = /^[A-Z0-9_-]{1,20}$/

export interface CareEntryDeps {
  /** The cooperative's name and contact phone; null when it does not exist. */
  profileOf(htxCode: string): Promise<{ name: string; phone: string | null } | null>
  enabled(htxCode: string): Promise<boolean>
  sessions: Pick<ChatSessionService, 'openCareSession' | 'findLiveCareSession' | 'recordCustomerMessage' | 'close'>
  enqueueReply(htxCode: string, sessionId: string, text: string): Promise<string | null>
}

/** How an unlinked customer enters a cooperative's care chat and how their later messages are routed (spec 2.1); same for both channels. */
export class CareEntry {
  constructor(private readonly deps: CareEntryDeps) {}

  /** Opens or resumes the customer's sales session in the cooperative; null (nothing opened) when it is unknown or has care off. */
  async start(channel: CareChannel, htxInput: string, externalUserId: string): Promise<{ htxCode: string; text: string } | null> {
    const htxCode = htxInput.trim().toUpperCase()
    if (!HTX_CODE_RE.test(htxCode)) return null
    const name = (await this.deps.profileOf(htxCode))?.name
    if (!name || !(await this.deps.enabled(htxCode))) return null
    const session = await this.deps.sessions.openCareSession(htxCode, channel, externalUserId)
    const text =
      session.status === 'handed_off'
        ? `Bạn đang trò chuyện với nhân viên ${name}. Nhân viên sẽ trả lời bạn sớm, bạn cứ nhắn thêm ở đây.`
        : `Xin chào! Bạn đang trò chuyện với ${name}. Bạn cần hỏi gì về sản phẩm, giá hay nguồn gốc chè của HTX?`
    return { htxCode, text }
  }

  /**
   * `handled` is true when the sender has a live session and the message went into it; the AI is asked only while the session is
   * open. When the cooperative has turned care off since, nothing is stored: the customer gets `reply` once (the cooperative's
   * phone) and the session is closed.
   */
  async route(channel: CareChannel, externalUserId: string, text: string): Promise<{ handled: boolean; reply?: string; htxCode?: string }> {
    const session = await this.deps.sessions.findLiveCareSession(channel, externalUserId)
    if (!session) return { handled: false }
    if (!(await this.deps.enabled(session.htxCode))) {
      const phone = (await this.deps.profileOf(session.htxCode))?.phone?.trim()
      await this.deps.sessions.close(session.htxCode, session.id).catch(() => undefined) // already closed or handed to a person elsewhere
      return { handled: true, htxCode: session.htxCode, reply: `HTX tạm ngừng tư vấn qua đây, mời liên hệ ${phone || 'trực tiếp HTX'}.` }
    }
    await this.deps.sessions.recordCustomerMessage(session, text)
    if (session.status === 'open') await this.deps.enqueueReply(session.htxCode, session.id, text)
    return { handled: true }
  }
}

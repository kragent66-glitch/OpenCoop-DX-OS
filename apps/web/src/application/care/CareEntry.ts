// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { logger } from '@/lib/logger'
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
  /** Closes the customer's care sessions and records that they want no more care messages (`care_opt_out`). Not wired yet: the command is then an ordinary message. */
  optOutCustomer?(htxCode: string, channel: CareChannel, externalUserId: string): Promise<void>
  /** Sends one plain message to the customer on their channel (used only to say an opt-out failed). Not wired yet either. */
  tell?(htxCode: string, channel: CareChannel, externalUserId: string, text: string): Promise<void>
}

export const OPT_OUT_FAILED_TEXT = 'Rất tiếc, yêu cầu dừng nhận tin chưa được ghi lại. Bạn vui lòng thử lại sau ít phút.'

/** The stop word of each channel: `/dung` on Telegram (also `/dung@bot`), `dừng` on Zalo. */
const OPT_OUT_WORD: Record<CareChannel, RegExp> = { telegram: /^\/dung(@\w+)?$/i, zalo: /^d(ừ|u)ng$/i }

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
    if (this.deps.optOutCustomer && OPT_OUT_WORD[channel].test(text.normalize('NFC').trim())) {
      try {
        await this.deps.optOutCustomer(session.htxCode, channel, externalUserId)
      } catch (err) {
        // A failed opt-out must not crash the webhook; the customer is told to try again.
        logger.error('Care: opt-out failed', { channel, err })
        await this.deps.tell?.(session.htxCode, channel, externalUserId, OPT_OUT_FAILED_TEXT).catch(() => undefined)
      }
      return true
    }
    await this.deps.sessions.recordCustomerMessage(session, text)
    if (session.status === 'open') await this.deps.enqueueReply(session.htxCode, session.id, text)
    return true
  }
}

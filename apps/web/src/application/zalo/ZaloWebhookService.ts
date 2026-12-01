// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CARE_ZALO_RE, type CareEntry } from '@/application/care/CareEntry'
import { hashLinkCode } from '@/domain/telegram/link-code'
import type { ZaloInboundEvent } from '@/domain/zalo/webhook-signature'
import type { ZaloInboundRepository, ZaloLink } from '@/domain/zalo/ports/ZaloInboundRepository'

/** The longest `msg_id` the relay's media route accepts; a longer one could never be reported done. */
export const MSG_ID_MAX = 128
export const TIMESTAMP_WINDOW_MS = 5 * 60 * 1000
export const LINK_INSTRUCTIONS =
  'Bạn chưa liên kết tài khoản. Mở trang Hồ sơ trong ứng dụng, bấm "Kết nối Zalo" để lấy mã, rồi gửi mã đó cho OA này. Mã chỉ dùng một lần và hết hạn sau 10 phút.'
/** Added to the instructions of a sender who is not linked when the care entry is offered. */
export const ZALO_CARE_HINT =
  'Nếu bạn là khách muốn hỏi HTX, hãy mở trang cửa hàng hoặc trang truy xuất (QR) của HTX, hoặc nhắn "mua <mã HTX>" để trò chuyện với HTX.'
export const LINKED_REPLY = 'Đã liên kết tài khoản. Bạn có thể nhắn cho OA này.'
// 96-bit codes are 12 random bytes in base64url: exactly 16 characters, so other chatter never costs a database read.
const CODE_SHAPE = /^[A-Za-z0-9_-]{16}$/

export type ZaloWebhookResult =
  | { outcome: 'duplicate' | 'stale_timestamp' | 'ignored' | 'intake' | 'image_pending' | 'care' }
  | { outcome: 'link_instructions'; reply: string }
  | { outcome: 'linked'; reply: string; htxCode: string }

/** The seam Task 6b fills: text from a linked sender goes to the plugin intake and the Zalo chat flow. */
export interface ZaloIntake {
  onText(link: ZaloLink, msgId: string, text: string): Promise<void>
}

/** Where the replies of the webhook go (the CS queue): the instructions for an unlinked sender and the linked confirmation. */
export interface ZaloReplySink {
  linkHelp(zaloUserId: string, text: string): Promise<unknown>
  linkDone(htxCode: string, zaloUserId: string, text: string): Promise<unknown>
  /** The greeting of a customer who entered a cooperative's care chat with `mua <HTX>`. */
  care?(htxCode: string, zaloUserId: string, text: string): Promise<unknown>
}

export const noZaloIntake: ZaloIntake = { onText: async () => undefined }

/**
 * Decides one verified inbound event: replay window, duplicate, link code, link check, then the intake seam.
 *
 * The dedupe row is committed before the link code and the link lookup run, so a failure there still loses that event (for a
 * link code the member just asks for a new one). A failure inside the intake removes the row (`intoIntake`). */
export class ZaloWebhookService {
  constructor(
    private readonly repo: ZaloInboundRepository,
    private readonly intake: ZaloIntake = noZaloIntake,
    private readonly now: () => Date = () => new Date(),
    private readonly replies?: ZaloReplySink,
    /** Customer care entry: only for a sender who is not linked. Absent means `mua <HTX>` is not offered. */
    private readonly care?: Pick<CareEntry, 'start' | 'route'>
  ) {}

  /** One verified event; a reply it calls for is queued here, and a queue failure never fails the event. */
  async handleEvent(event: ZaloInboundEvent): Promise<ZaloWebhookResult> {
    const result = await this.decide(event)
    if (result.outcome === 'link_instructions') await this.replies?.linkHelp(event.zaloUserId, result.reply).catch(() => undefined)
    if (result.outcome === 'linked') await this.replies?.linkDone(result.htxCode, event.zaloUserId, result.reply).catch(() => undefined)
    return result
  }

  private async decide(event: ZaloInboundEvent): Promise<ZaloWebhookResult> {
    if (!event.msgId || event.msgId.length > MSG_ID_MAX) return { outcome: 'ignored' }
    const now = this.now()
    if (!Number.isFinite(event.timestampMs) || Math.abs(now.getTime() - event.timestampMs) > TIMESTAMP_WINDOW_MS) return { outcome: 'stale_timestamp' }
    // Only a linked sender's image is downloaded (media pending); an unlinked one is recorded for dedupe and gets the instructions.
    const link = event.kind === 'image' ? await this.repo.activeLinkByZaloUser(event.zaloUserId) : null
    const imageUrl = link ? event.imageUrl : null
    const fresh = await this.repo.recordInbound({ msgId: event.msgId, zaloUserId: event.zaloUserId, kind: event.kind, imageUrl }, now)
    if (!fresh) return { outcome: 'duplicate' }
    if (event.kind === 'text') return this.handleText(event.zaloUserId, event.msgId, event.text)
    if (!link) return { outcome: 'link_instructions', reply: LINK_INSTRUCTIONS }
    // The caption is read like any text of a linked sender.
    if (event.text.trim()) await this.intoIntake(link, event.msgId, event.text.trim())
    return { outcome: 'image_pending' }
  }

  /** The intake runs after the dedupe row is committed: when it throws, the row goes so Zalo's retry is processed, not dropped. */
  private async intoIntake(link: ZaloLink, msgId: string, text: string): Promise<void> {
    try {
      await this.intake.onText(link, msgId, text)
    } catch (err) {
      await this.repo.forgetInbound?.(msgId).catch(() => undefined)
      throw err
    }
  }

  /** An unlinked sender: `mua <HTX>` opens their care session, a later message goes into the live one; null leaves the instructions. */
  private async intoCare(zaloUserId: string, body: string): Promise<ZaloWebhookResult | null> {
    if (!this.care) return null
    const code = CARE_ZALO_RE.exec(body)?.[1]
    if (code) {
      const entered = await this.care.start('zalo', code, zaloUserId)
      if (!entered) return null
      await this.replies?.care?.(entered.htxCode, zaloUserId, entered.text).catch(() => undefined)
      return { outcome: 'care' }
    }
    const routed = await this.care.route('zalo', zaloUserId, body)
    if (!routed.handled) return null
    if (routed.reply && routed.htxCode) await this.replies?.care?.(routed.htxCode, zaloUserId, routed.reply).catch(() => undefined)
    return { outcome: 'care' }
  }

  async handleText(zaloUserId: string, msgId: string, text: string): Promise<ZaloWebhookResult> {
    const body = text.trim()
    if (!body) return { outcome: 'ignored' }
    if (CODE_SHAPE.test(body)) {
      const now = this.now()
      const owner = await this.repo.consumeLinkCode(hashLinkCode(body), now)
      if (owner) {
        await this.repo.replaceLink({ zaloUserId, userId: owner.userId, userName: owner.userName, role: owner.role, htxCode: owner.htxCode }, now)
        return { outcome: 'linked', reply: LINKED_REPLY, htxCode: owner.htxCode }
      }
    }
    const link = await this.repo.activeLinkByZaloUser(zaloUserId)
    if (!link) return (await this.intoCare(zaloUserId, body)) ?? { outcome: 'link_instructions', reply: this.care ? `${LINK_INSTRUCTIONS} ${ZALO_CARE_HINT}` : LINK_INSTRUCTIONS }
    await this.intoIntake(link, msgId, body)
    return { outcome: 'intake' }
  }
}

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// NOT CONFIRMED (task 6a): the signature formula, its header name, the event JSON shapes and the image hosts of the Zalo OA
// webhook could not be read from Zalo's official documentation. The pages under
//   https://developers.zalo.me/docs/official-account/webhook/tong-quan
//   https://developers.zalo.me/docs/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan-van-ban
// render with JavaScript and return only their titles to an automated fetch. Third-party code describes
// "X-ZEvent-Signature: mac = sha256(appId + data + timestamp + OA secret key)", but that is not an official source, so it is
// not used. Everything else of the inbound path is built behind this one function: it is the only place to change once the
// formula and the event shapes are read from the official page (then also fill ZALO_MEDIA_HOSTS in platform/zalo).

/**
 * The one switch of the inbound path. It stays false until `verifyAndParseZaloEvent` below is written from Zalo's official
 * documentation (and `ZALO_MEDIA_HOSTS` in platform/zalo is filled). While it is false the profile cards are hidden and no
 * link code is issued, so no member is shown a feature that cannot work. The person who fills in the seam flips it.
 *
 * Things to check on the official page when filling the seam (they may need more than the function body):
 * - an image event may carry several attachments under one `msg_id`: then `ZaloInboundEvent`, the primary key of
 *   `platform.zalo_inbound` and the media lease rows must change, not only this function;
 * - `msgId` is at most 128 characters (`MSG_ID_MAX`); the service ignores a longer one;
 * - the signature, the 5 minute window and the dedupe by `msg_id` are already built around it.
 */
export const ZALO_INBOUND_VERIFIED = false

export type ZaloInboundKind = 'text' | 'image'

/** An event reduced to what the service needs. `timestampMs` is the event time in epoch milliseconds. */
export interface ZaloInboundEvent {
  /** 1 to 128 characters (`MSG_ID_MAX`). */
  msgId: string
  zaloUserId: string
  kind: ZaloInboundKind
  /** The text, or the caption of an image ('' when none). */
  text: string
  imageUrl: string | null
  timestampMs: number
}

export type ZaloVerdict =
  | { status: 'not_verified' }
  | { status: 'bad_signature' }
  /** `event` is null for an event kind the platform ignores. */
  | { status: 'ok'; event: ZaloInboundEvent | null }

export interface ZaloVerifyInput {
  appId: string
  rawBody: string
  headers: Headers
  secret: string
}

/** Verifies the signature of a webhook request and parses its event. Refuses every request until the formula is confirmed. */
export function verifyAndParseZaloEvent(_input: ZaloVerifyInput): ZaloVerdict {
  return { status: 'not_verified' }
}

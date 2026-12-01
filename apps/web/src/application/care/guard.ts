// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareGrounding } from '@/domain/care/grounding'

export type GuardResult =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'redacted' | 'unknown_code' | 'uncited_code' | 'unknown_price' | 'unknown_link' | 'unknown_number' }

const fail = (reason: Exclude<GuardResult, { ok: true }>['reason']): GuardResult => ({ ok: false, reason })
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const norm = (s: string) => s.normalize('NFC').toLowerCase()

const URL_RE = /(?:https?:\/\/|www\.)[^\s)>\]]+/g
// A bare domain such as evil.com/pay; the list is the ones a scam link would use, not every TLD.
const DOMAIN_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|vn|net|org|io|xyz|me|info|link|app|co|top|site|online|club)\b(?:\/[^\s)>\]]*)?/g
const TRACE_LINK = /\/q\/([a-z0-9_-]+)/g
const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g
const NUMBER = '(\\d{1,3}(?:[.,]\\d{3})+|\\d+(?:[.,]\\d+)?)'
// Longest unit first. A unit must not be followed by a letter or digit, so "2 kg" or "5 trong" are not money.
const UNITS: [string, number][] = [
  ['trăm nghìn', 100000], ['trăm ngàn', 100000], ['triệu', 1e6], ['trieu', 1e6], ['nghìn', 1e3], ['nghin', 1e3], ['ngàn', 1e3], ['ngan', 1e3],
  ['đồng', 1], ['dong', 1], ['vnđ', 1], ['vnd', 1], ['₫', 1], ['đ', 1], ['tr', 1e6], ['k', 1e3],
]
const MONEY = new RegExp(`${NUMBER}\\s*(${UNITS.map(([u]) => u).join('|')})(?![a-zà-ỹ0-9])`, 'g')
const WORD_AMOUNT = /(?:nghìn|nghin|ngàn|ngan|triệu|trieu)(?![a-zà-ỹ])/
const WEIGHT_AFTER = /^\s*(?:g|gr|gram|kg|ml|l|lít|cm|mm|m2|%)(?![a-zà-ỹ0-9])/

function matches(text: string, pattern: RegExp): RegExpExecArray[] {
  const found: RegExpExecArray[] = []
  const re = new RegExp(pattern.source, pattern.flags)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) found.push(m)
  return found
}

function amount(raw: string): number {
  const grouped = /^\d{1,3}([.,]\d{3})+$/.test(raw)
  return Number(grouped ? raw.replace(/[.,]/g, '') : raw.replace(',', '.'))
}

// The `care` query parameter names the chat session (care-ref.ts); it never makes a link a different link.
const stripCareRef = (u: string) => u.replace(/([?&])care=[^&#\s]*&?/, '$1').replace(/[?&]$/, '')
const trimUrl = (u: string) => stripCareRef(u.replace(/[.,;:!?]+$/, '')).replace(/\/+$/, '')
const hostOf = (u: string) => u.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0]

/** Phone of the contact written with any separators between its digits. */
function phoneRe(phone: string | null): RegExp | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits.length >= 6 ? new RegExp(digits.split('').join('[ .-]?'), 'g') : null
}

/**
 * Spec 2.2 guard, on the reply only (never the customer's text). A reply passes when:
 * - it holds no redaction mark; every link is one of the grounding's links; every product/lot/certificate identifier is in the grounding;
 *   a product or lot code in the text is also in `cited`;
 * - every money expression (đ, ₫, đồng, vnđ, k, nghìn, ngàn, tr, triệu, trăm nghìn, with or without a space, decimals and thousand
 *   separators) equals a grounding price; no bare number of 1000 or more remains; no run of 8 or more digits that is not the contact phone.
 * Deliberate limit: a total the AI computes itself (2 x 120.000đ) is not a grounding price, so it is refused and a person answers.
 */
export function checkReplyAgainstGrounding(reply: { reply_parts: string[]; cited: string[] }, grounding: CareGrounding, opts: { citeAll?: boolean } = {}): GuardResult {
  if (reply.reply_parts.length === 0 || reply.reply_parts.some((p) => !p.trim())) return fail('empty')
  const orderable = [...grounding.products.map((p) => p.code), ...grounding.lots.map((l) => l.code)]
  const known = [...orderable, ...grounding.certificates.map((c) => c.number)].map(norm)
  const cited = opts.citeAll ? orderable.map(norm) : reply.cited.map(norm)
  if (cited.some((c) => orderable.map(norm).indexOf(c) < 0)) return fail('unknown_code')

  let text = norm(reply.reply_parts.join('\n'))
  if (/\[đã ẩn\]/.test(text)) return fail('redacted')

  // Links: each one must be a grounding link (the same host for a bare domain).
  const allowedUrls = [grounding.shop_url, grounding.htx_url, ...grounding.products.map((p) => p.url), ...grounding.lots.map((l) => l.url)].filter((u): u is string => !!u).map((u) => trimUrl(norm(u)))
  const allowedHosts = allowedUrls.map(hostOf)
  for (const m of matches(text, URL_RE)) if (allowedUrls.indexOf(trimUrl(m[0])) < 0) return fail('unknown_link')
  text = text.replace(URL_RE, ' ')
  for (const m of matches(text, DOMAIN_RE)) if (allowedHosts.indexOf(hostOf(m[0])) < 0) return fail('unknown_link')
  text = text.replace(DOMAIN_RE, ' ')

  // Codes: a mentioned product or lot code must be cited; a `/q/<code>` link names a lot.
  const mentioned = matches(text, TRACE_LINK).map((m) => m[1])
  for (const code of known) {
    const re = new RegExp(`(?<![a-z0-9-])${escape(code)}(?![a-z0-9-])`, 'g')
    if (!re.test(text)) continue
    if (orderable.map(norm).indexOf(code) >= 0) mentioned.push(code)
    text = text.replace(re, ' ')
  }
  text = text.replace(TRACE_LINK, ' ')
  for (const code of mentioned) {
    if (known.indexOf(code) < 0) return fail('unknown_code')
    if (cited.indexOf(code) < 0) return fail('uncited_code')
  }
  const phone = phoneRe(grounding.contact.phone)
  if (phone) text = text.replace(phone, ' ')
  text = text.replace(DATE_RE, ' ')

  // Prices: every money expression converts to VND and equals a grounding price.
  const prices = grounding.products.map((p) => p.price_vnd)
  for (const m of matches(text, MONEY)) {
    const mult = UNITS.filter(([u]) => u === m[2])[0][1]
    if (prices.indexOf(Math.round(amount(m[1]) * mult)) < 0) return fail('unknown_price')
  }
  text = text.replace(MONEY, ' ')
  if (WORD_AMOUNT.test(text)) return fail('unknown_price')

  // Identifiers left over: letters mixed with digits (4+ characters), or the shape of a product code (P9). A number with a unit (100g) is not one.
  for (const t of matches(text, /[a-zà-ỹ0-9]+(?:-[a-zà-ỹ0-9]+)*/g).map((m) => m[0])) {
    if (!/[a-z]/.test(t) || !/\d/.test(t) || /^\d[\d.,]*[a-zà-ỹ]{1,3}$/.test(t)) continue
    if (t.length >= 4 || /^[a-z]{1,4}-?\d{1,6}$/.test(t)) return fail('unknown_code')
  }

  // Digits: bare numbers of 1000 or more (weights excepted) and runs of 8 or more digits (phone or account numbers) are refused.
  if (/\d{8,}/.test(text.replace(/(?<=\d)[ .-](?=\d)/g, ''))) return fail('unknown_number')
  for (const m of matches(text, /\d{1,3}(?:[.,]\d{3})+|\d+/g)) {
    const value = amount(m[0])
    if (value >= 1000 && !WEIGHT_AFTER.test(text.slice(m.index + m[0].length))) return fail('unknown_price')
  }
  return { ok: true }
}

/** The quick replies for staff that pass the same rules; they may name any code of the grounding, so no citation is required. */
export function filterQuickReplies(quick: string[], grounding: CareGrounding): string[] {
  return quick.filter((q) => checkReplyAgainstGrounding({ reply_parts: [q], cited: [] }, grounding, { citeAll: true }).ok)
}

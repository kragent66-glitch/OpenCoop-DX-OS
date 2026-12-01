// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareGrounding } from '@/domain/care/grounding'

export type GuardResult = { ok: true } | { ok: false; reason: 'empty' | 'unknown_code' | 'uncited_code' | 'unknown_price' }

// Lot codes look like TC-CHE-20261110-001 (two hyphens or more); `/q/<code>` links name a code too.
const CODE_LIKE = /(?<![A-Za-z0-9-])[A-Za-z0-9]+(?:-[A-Za-z0-9]+){2,}(?![A-Za-z0-9-])/g
const TRACE_LINK = /\/q\/([A-Za-z0-9_-]+)/g
// A price is a number followed by đ, VNĐ or k; a weight such as 100g is not one.
const PRICE = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(đ|₫|vnđ|vnd|k)(?![a-zA-Z0-9\u00C0-\u1EF9])/gi

function priceOf(raw: string, unit: string): number {
  const grouped = /^\d{1,3}([.,]\d{3})+$/.test(raw)
  const value = Number(grouped ? raw.replace(/[.,]/g, '') : raw.replace(',', '.'))
  return unit.toLowerCase() === 'k' ? Math.round(value * 1000) : Math.round(value)
}

function matches(text: string, pattern: RegExp): RegExpExecArray[] {
  const found: RegExpExecArray[] = []
  const re = new RegExp(pattern.source, pattern.flags)
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) found.push(m)
  return found
}

/**
 * Spec 2.2: every code the reply cites or mentions must be in the grounding, a code in the text must be cited, and every price
 * must equal a grounding price. Anything else means the reply is not sent. Only the reply is read, never the customer's text.
 */
export function checkReplyAgainstGrounding(reply: { reply_parts: string[]; cited: string[] }, grounding: CareGrounding): GuardResult {
  if (reply.reply_parts.length === 0) return { ok: false, reason: 'empty' }
  const catalog = [...grounding.products, ...grounding.lots].map((x) => x.code)
  const known = catalog.map((c) => c.toUpperCase())
  const cited = reply.cited.map((c) => c.toUpperCase())
  if (cited.some((c) => known.indexOf(c) < 0)) return { ok: false, reason: 'unknown_code' }

  const text = reply.reply_parts.join('\n')
  const mentioned = [...matches(text, CODE_LIKE).map((m) => m[0]), ...matches(text, TRACE_LINK).map((m) => m[1])].map((c) => c.toUpperCase())
  for (const code of catalog) {
    // A catalog code is compared whole-word and in its own case, so "p1" in prose is not a code.
    if (new RegExp(`(?<![A-Za-z0-9-])${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`).test(text)) mentioned.push(code.toUpperCase())
  }
  for (const code of mentioned) {
    if (known.indexOf(code) < 0) return { ok: false, reason: 'unknown_code' }
    if (cited.indexOf(code) < 0) return { ok: false, reason: 'uncited_code' }
  }

  const prices = grounding.products.map((p) => p.price_vnd)
  for (const m of matches(text, PRICE)) if (prices.indexOf(priceOf(m[1], m[2])) < 0) return { ok: false, reason: 'unknown_price' }
  return { ok: true }
}

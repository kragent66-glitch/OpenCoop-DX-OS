// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareGrounding } from '@/domain/care/grounding'
import { withCareRef } from './care-ref'

export type RenderResult =
  | { ok: true; parts: string[]; /** Product codes the reply names, from its placeholders. */ products: string[] }
  | { ok: false; reason: 'empty' | 'malformed' | 'unknown_placeholder' | 'forbidden_text' | 'redacted' }

// `new RegExp(.., 'u')` from a string: the build target does not accept the `u` flag in a literal.
const re = (source: string, flags = '') => new RegExp(source, `${flags}u`)

const KEYED = re('\\{(price|product|lot|lot_link|product_link|cert):([^{}\\s]+)\\}', 'g')
const PLAIN = re('\\{(shop|htx_page|phone|address)\\}', 'g')
const ANY_PLACEHOLDER = re('\\{(?:(?:price|product|lot|lot_link|product_link|cert):[^{}\\s]+|shop|htx_page|phone|address)\\}', 'g')
/** The mask the redactor writes (`providers/redaction.py` MASK): a model that saw masked data may echo it. */
const REDACTION_MARK = '[đã ẩn]'

const NUMBER_WORD = '(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|lẻ|rưỡi)'
// Words that make an amount, as whole words. `đồng ý`, `xu hướng` and `năm nay` are ordinary speech and stay allowed.
const AMOUNT_WORDS = re(
  [
    '(?<!\\p{L})(?:đồng(?! (?:ý|thời|bộ|nghiệp))|vnđ|vnd|usd|nghìn|nghin|ngàn|triệu|trieu|tỷ|tỉ|chục|trăm|xu(?! hướng))(?!\\p{L})',
    `(?<!\\p{L})giá\\s+${NUMBER_WORD}(?!\\p{L})(?!\\s+(?:nay|ngoái|sau|trước|mới|qua))`,
    `(?<!\\p{L})${NUMBER_WORD}\\s+k(?!\\p{L})`,
  ].join('|')
)
const NUMBER = re('\\p{N}')
const CURRENCY = re('[\\p{Sc}$€£¥]')
const DOMAIN = re('[a-z0-9-]+\\.[a-z]{2,}(?!\\p{L})')
const SCHEME = re('[a-z][a-z0-9+.-]*:')
const FORMAT_CHARS = re('\\p{Cf}', 'g')

const fmtPrice = (vnd: number) => `${String(vnd).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`
const fmtDay = (iso: string) => iso.split('-').reverse().join('/')

/** Plain words only: no digit, currency, amount word, handle, domain or scheme once format characters are gone and the text is NFKC. */
function plainWords(outside: string): boolean {
  const clean = outside.replace(FORMAT_CHARS, '')
  const folded = clean.normalize('NFKC').toLowerCase()
  if (NUMBER.test(clean) || NUMBER.test(folded)) return false
  return !(CURRENCY.test(folded) || AMOUNT_WORDS.test(folded) || folded.indexOf('@') >= 0 || DOMAIN.test(folded) || SCHEME.test(folded))
}

function renderOne(part: string, g: CareGrounding, sessionId: string, products: string[]): string | { reason: Exclude<RenderResult, { ok: true }>['reason'] } {
  if (!part.trim()) return { reason: 'empty' }
  const outside = part.replace(ANY_PLACEHOLDER, ' ')
  if (/[{}]/.test(outside)) return { reason: 'malformed' }
  if (outside.replace(FORMAT_CHARS, '').normalize('NFKC').toLowerCase().indexOf(REDACTION_MARK.normalize('NFKC')) >= 0) return { reason: 'redacted' }
  if (!plainWords(outside)) return { reason: 'forbidden_text' }

  let unknown = false
  const product = (code: string) => g.products.filter((p) => p.code === code)[0]
  const lot = (code: string) => g.lots.filter((l) => l.code === code)[0]
  const out = part
    .replace(KEYED, (_m, kind: string, key: string) => {
      const p = kind.indexOf('product') === 0 || kind === 'price' ? product(key) : undefined
      const l = kind.indexOf('lot') === 0 ? lot(key) : undefined
      const c = kind === 'cert' ? g.certificates.filter((x) => x.number === key)[0] : undefined
      const found = p ?? l ?? c
      if (!found) {
        unknown = true
        return ''
      }
      if (p && products.indexOf(p.code) < 0) products.push(p.code)
      switch (kind) {
        case 'price': return fmtPrice(p!.price_vnd)
        case 'product': return `${p!.name} ${p!.pack}`
        case 'lot': return l!.code
        case 'lot_link': return l!.url
        case 'product_link':
          if (!p!.url) unknown = true
          return p!.url ? withCareRef(p!.url, sessionId) : ''
        default: return `${c!.kind} số ${c!.number}, hạn ${fmtDay(c!.expires_on)}`
      }
    })
    .replace(PLAIN, (_m, kind: string) => {
      const value = kind === 'shop' ? (g.shop_url ? withCareRef(g.shop_url, sessionId) : null) : kind === 'htx_page' ? g.htx_url : kind === 'phone' ? g.contact.phone : g.contact.address
      if (!value) unknown = true
      return value ?? ''
    })
  return unknown ? { reason: 'unknown_placeholder' } : out
}

/**
 * Spec 2.2, as an allowlist: the model writes plain words and placeholders only (`{price:<code>}`, `{product:<code>}`, `{lot:<code>}`,
 * `{lot_link:<code>}`, `{product_link:<code>}`, `{shop}`, `{htx_page}`, `{phone}`, `{address}`, `{cert:<number>}`), and the web renders every
 * fact from the grounding. Outside the placeholders any digit, currency, amount word, handle, domain or scheme fails the reply, and so does
 * an unknown placeholder key; then nothing is sent and the session goes to a person. A total the AI computes itself cannot be written.
 */
export function renderCareReply(parts: string[], grounding: CareGrounding, sessionId: string): RenderResult {
  if (parts.length === 0) return { ok: false, reason: 'empty' }
  const products: string[] = []
  const rendered: string[] = []
  for (const part of parts) {
    const out = renderOne(part, grounding, sessionId, products)
    if (typeof out !== 'string') return { ok: false, reason: out.reason }
    rendered.push(out)
  }
  return { ok: true, parts: rendered, products }
}

/** The quick replies for staff go through the same rules and rendering; the ones that fail are dropped. */
export function renderQuickReplies(quick: string[], grounding: CareGrounding, sessionId: string): string[] {
  return quick.flatMap((q) => {
    const out = renderCareReply([q], grounding, sessionId)
    return out.ok ? out.parts : []
  })
}

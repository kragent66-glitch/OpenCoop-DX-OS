// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CareGrounding } from '@/domain/care/grounding'
import { withCareRef } from './care-ref'

export type RenderResult =
  | { ok: true; parts: string[]; /** Product codes the reply names, from its placeholders. */ products: string[] }
  | { ok: false; reason: 'empty' | 'malformed' | 'unknown_placeholder' | 'forbidden_text' | 'redacted' }

// `new RegExp(.., 'u')` from a string: the build target does not accept the `u` flag in a literal.
const re = (source: string, flags = '') => new RegExp(source, `${flags}u`)

// One regex for every placeholder, used both to blank them out for the checks and to render them in a single pass over the model text.
const PLACEHOLDER = re('\\{(?:(price|product|lot|lot_link|product_link|cert):([^{}\\s]+)|(shop|htx_page|phone|address))\\}', 'g')
/** The mask the redactor writes (`providers/redaction.py` MASK): a model that saw masked data may echo it. */
const REDACTION_MARK = '[đã ẩn]'

const DIGIT_WORD = '(?:không|một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|tám|chín|mười|linh|lẻ)'
const NUMBER_WORD = '(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|lẻ|rưỡi)'
// Words that make an amount, as whole words. `đồng ý`, `xu hướng` and `năm nay` are ordinary speech and stay allowed.
const AMOUNT_WORDS = re(
  [
    '(?<!\\p{L})(?:đồng(?! (?:ý|thời|bộ|nghiệp))|vnđ|vnd|usd|nghìn|nghin|ngàn|triệu|trieu|tỷ|tỉ|chục|trăm|xu(?! hướng))(?!\\p{L})',
    `(?<!\\p{L})giá\\s+${NUMBER_WORD}(?!\\p{L})(?!\\s+(?:nay|ngoái|sau|trước|mới|qua))`,
    // A number word before a unit letter (`mười lăm k`, `hai lăm ka`): the union also takes lăm, mốt, tư, linh.
    `(?<!\\p{L})(?:${NUMBER_WORD}|${DIGIT_WORD})\\s+(?:k|ka|đ|tr|củ)(?!\\p{L})`,
    // English number and currency words (whole words).
    '(?<![\\p{L}])(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|dollars?|dong)(?![\\p{L}])',
  ].join('|')
)
// Four or more Vietnamese digit words in a row, in any spacing: a number or a phone read out in words.
const DIGIT_RUN = re(`(?<!\\p{L})${DIGIT_WORD}(?:[\\s,.-]*${DIGIT_WORD}){3,}(?!\\p{L})`)
const NUMBER = re('\\p{N}')
const CURRENCY = re('[\\p{Sc}$€£¥]')
// Every full stop that a client may read as a dot (NFKC maps most to `.`, not U+3002 and U+FF61).
const DOT = '[.\\u3002\\uFF61\\u2024\\uFF0E\\uFE52\\u0589\\u06D4\\u0701\\u0702\\u1362\\u166E\\u1803\\u1809\\u2E3C\\uA4FF\\uA60E\\uA6F3]'
const DOMAIN = re(`[a-z0-9-]+${DOT}[a-z]{2,}(?!\\p{L})`)
// A real scheme: a known name, or a token that starts with a letter run and a colon followed directly by a non-space. "như sau:" is a plain colon.
const SCHEME = re('(?<![\\p{L}\\p{N}+.-])(?:(?:https?|javascript|vbscript|data|blob|file|ftp|tel|sms|mailto|zalo|tg|viber|whatsapp|intent|wss?):|[a-z][a-z0-9+.-]+:(?=\\S))')
// Braces and their lookalikes; NFKC already folds the full-width ones to `{` and `}`.
const BRACES = re('[{}\\u2774\\u2775\\u2983\\u2984\\uFE5B\\uFE5C\\uFF5B\\uFF5D]')
const FORMAT_CHARS = re('\\p{Cf}', 'g')

const fmtPrice = (vnd: number) => `${String(vnd).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}đ`
const fmtDay = (iso: string) => iso.split('-').reverse().join('/')

const LETTER = re('\\p{L}')
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A product's own name and pack from the catalogue ("Hộp 500g", "Chè loại 1") are words of the grounding, not amounts the model made up:
 * they are taken out before the allowlist runs. Only an exact match counts, and a value with no letter or under three characters never does.
 */
function withoutCatalogueWords(text: string, g: CareGrounding): string {
  const words = g.products
    .flatMap((p) => [p.name, p.pack])
    .map((w) => (w ?? '').trim())
    .filter((w) => w.length >= 3 && LETTER.test(w))
    .sort((a, b) => b.length - a.length)
  // The rest of the text is left exactly as written, so the allowlist still sees its raw form (a Roman numeral is not folded to letters).
  // A match becomes a plain word, not a space: "oolong.vn" must still read as a domain ("sp.vn"), and "oolong:x" as a scheme.
  return words.reduce((out, w) => out.replace(re(escapeRe(w), 'gi'), 'sp'), text)
}

// Health, pregnancy, children and food-safety questions go to a person (spec 2.2: the AI never advises on them). Words whose unaccented
// form is also an everyday word ("thuốc"/"thuộc", "dạ dày"/"đã đầy", "dư lượng"/"đủ lượng", "có hại"/"có hai") are matched with their accents only.
const HEALTH_ACCENTED = re('(?<!\\p{L})(?:thuốc|dạ dày|thai kỳ|thai phụ|trẻ em|trẻ nhỏ|em bé|an toàn thực phẩm|dư lượng|chữa|có hại|độc hại|tim mạch|mất ngủ|sức khỏe|sức khoẻ)(?!\\p{L})')
const HEALTH_PLAIN = re('(?<!\\p{L})(?:ba bau|mang thai|co thai|thai ky|thai phu|benh|tieu duong|huyet ap|tim mach|mat ngu|di ung|ngo doc|suc khoe|tac dung phu|bac si|cho con bu|tre em|tre nho|an toan thuc pham)(?!\\p{L})')
const stripAccents = (text: string) => text.normalize('NFD').replace(re('\\p{M}', 'g'), '').replace(/đ/g, 'd')

/** True when the customer asks about health, pregnancy, children or food safety, with or without accents. */
export function isHealthQuestion(text: string): boolean {
  const folded = text.replace(FORMAT_CHARS, '').normalize('NFKC').toLowerCase()
  return HEALTH_ACCENTED.test(folded) || HEALTH_PLAIN.test(stripAccents(folded))
}

/** Plain words only: no digit, currency, amount word, handle, domain or scheme once format characters are gone and the text is NFKC. */
function plainWords(outside: string): boolean {
  const clean = outside.replace(FORMAT_CHARS, '')
  const folded = clean.normalize('NFKC').toLowerCase()
  if (NUMBER.test(clean) || NUMBER.test(folded)) return false
  return !(CURRENCY.test(folded) || AMOUNT_WORDS.test(folded) || DIGIT_RUN.test(folded) || folded.indexOf('@') >= 0 || DOMAIN.test(folded) || SCHEME.test(folded))
}

/** True when a text passes the same allowlist as a reply: plain words, no placeholder or brace, nothing an amount, link or contact can hide in. */
export function isPlainText(text: string): boolean {
  const clean = text.replace(FORMAT_CHARS, '').normalize('NFKC')
  return text.trim().length > 0 && !BRACES.test(clean) && clean.toLowerCase().indexOf(REDACTION_MARK.normalize('NFKC')) < 0 && plainWords(text)
}

function renderOne(part: string, g: CareGrounding, sessionId: string, products: string[]): string | { reason: Exclude<RenderResult, { ok: true }>['reason'] } {
  if (!part.trim()) return { reason: 'empty' }
  const outside = withoutCatalogueWords(part.replace(PLACEHOLDER, ' '), g)
  if (BRACES.test(outside.replace(FORMAT_CHARS, '').normalize('NFKC'))) return { reason: 'malformed' }
  if (outside.replace(FORMAT_CHARS, '').normalize('NFKC').toLowerCase().indexOf(REDACTION_MARK.normalize('NFKC')) >= 0) return { reason: 'redacted' }
  if (!plainWords(outside)) return { reason: 'forbidden_text' }

  let unknown = false
  const product = (code: string) => g.products.filter((p) => p.code === code)[0]
  const lot = (code: string) => g.lots.filter((l) => l.code === code)[0]
  // One pass over the model's text: a value taken from the grounding is never scanned again, so it cannot expand another placeholder.
  const out = part.replace(PLACEHOLDER, (_m, kind: string | undefined, key: string | undefined, plain: string | undefined) => {
    if (plain) {
      const value = plain === 'shop' ? (g.shop_url ? withCareRef(g.shop_url, sessionId) : null) : plain === 'htx_page' ? g.htx_url : plain === 'phone' ? g.contact.phone : g.contact.address
      if (!value) unknown = true
      return value ?? ''
    }
    const p = kind === 'price' || kind === 'product' || kind === 'product_link' ? product(key as string) : undefined
    const l = kind === 'lot' || kind === 'lot_link' ? lot(key as string) : undefined
    const c = kind === 'cert' ? g.certificates.filter((x) => x.number === key)[0] : undefined
    // A lot without a trace page is no known target for {lot_link:...}: same refusal as an unknown code, so no dead /q link is ever sent.
    if (!(p ?? l ?? c) || (kind === 'lot_link' && !l!.url)) {
      unknown = true
      return ''
    }
    if (p && products.indexOf(p.code) < 0) products.push(p.code)
    switch (kind) {
      case 'price': return fmtPrice(p!.price_vnd)
      case 'product': return `${p!.name} ${p!.pack}`
      case 'lot': return l!.code
      case 'lot_link': return l!.url as string
      case 'product_link': {
        // The catalogue has no product pages yet: fall back to the shop link, with the same rule as {shop}.
        const link = p!.url ?? g.shop_url
        if (!link) unknown = true
        return link ? withCareRef(link, sessionId) : ''
      }
      default: return `${c!.kind} số ${c!.number}, hạn ${fmtDay(c!.expires_on)}`
    }
  })
  if (unknown) return { reason: 'unknown_placeholder' }
  // A brace or lookalike still in the rendered text (from a grounding value) is refused too.
  return BRACES.test(out.replace(FORMAT_CHARS, '').normalize('NFKC')) ? { reason: 'malformed' } : out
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

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** Query parameter that carries the care session through a shop link, so an order can name the chat it came from. */
export const CARE_REF_PARAM = 'care'

/** `url` with `?care=<sessionId>` added (before any fragment); a link that already carries one is left as it is. */
export function withCareRef(url: string, sessionId: string): string {
  if (new RegExp(`[?&]${CARE_REF_PARAM}=`).test(url)) return url
  const hash = url.indexOf('#')
  const base = hash < 0 ? url : url.slice(0, hash)
  return `${base}${base.includes('?') ? '&' : '?'}${CARE_REF_PARAM}=${encodeURIComponent(sessionId)}${hash < 0 ? '' : url.slice(hash)}`
}

/** Adds the reference to every shop link (the shop page and the product links of the grounding) in one reply part. */
export function withCareRefInText(text: string, urls: (string | null | undefined)[], sessionId: string): string {
  const known = urls.filter((u): u is string => !!u).sort((a, b) => b.length - a.length)
  if (known.length === 0) return text
  const re = new RegExp(known.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  return text.replace(re, (u) => withCareRef(u, sessionId))
}

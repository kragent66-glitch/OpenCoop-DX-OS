// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { checkReplyAgainstGrounding } from '@/application/care/guard'
import type { CareGrounding } from '@/domain/care/grounding'

const GROUNDING: CareGrounding = {
  htx_name: 'HTX Thử',
  contact: { address: 'Thái Nguyên', phone: '0900000000', email: null },
  shop_url: null,
  products: [{ code: 'P1', name: 'Chè Shan', pack: '100g', price_vnd: 120000, in_stock: true, url: null }],
  lots: [{ code: 'TC-CHE-20261110-001', commodity: 'Chè', url: 'https://x.test/q/TC-CHE-20261110-001' }],
  certificates: [],
}
const reply = (parts: string[], cited: string[] = []) => ({ reply_parts: parts, cited })

describe('care guard (spec 2.2)', () => {
  it('passes a reply whose price equals a grounding price and whose codes are cited', () => {
    expect(checkReplyAgainstGrounding(reply(['Chè Shan P1 giá 120.000đ ạ.', 'Truy xuất: /q/TC-CHE-20261110-001'], ['P1', 'TC-CHE-20261110-001']), GROUNDING)).toEqual({ ok: true })
  })
  it.each(['120k', '120.000 VNĐ', '120000đ', '120,000đ'])('accepts the same price written as %s', (price) => {
    expect(checkReplyAgainstGrounding(reply([`Giá ${price} ạ.`]), GROUNDING)).toEqual({ ok: true })
  })
  it('refuses a lot that is not in the grounding', () => {
    expect(checkReplyAgainstGrounding(reply(['Lô TC-CHE-20261111-009 còn hàng.'], []), GROUNDING)).toEqual({ ok: false, reason: 'unknown_code' })
  })
  it('refuses an unknown code in a /q/ link even without hyphens', () => {
    expect(checkReplyAgainstGrounding(reply(['Xem /q/abc123 nhé.']), GROUNDING)).toEqual({ ok: false, reason: 'unknown_code' })
  })
  it('refuses a cited code that is not in the grounding', () => {
    expect(checkReplyAgainstGrounding(reply(['Dạ có ạ.'], ['P9']), GROUNDING)).toEqual({ ok: false, reason: 'unknown_code' })
  })
  it('refuses a price that no grounding price matches', () => {
    expect(checkReplyAgainstGrounding(reply(['Giá chỉ 10k thôi ạ.'], ['P1']), GROUNDING)).toEqual({ ok: false, reason: 'unknown_price' })
    expect(checkReplyAgainstGrounding(reply(['Giá 99.000đ.']), GROUNDING)).toEqual({ ok: false, reason: 'unknown_price' })
  })
  it('refuses a known code that appears in the text but not in cited', () => {
    expect(checkReplyAgainstGrounding(reply(['Sản phẩm P1 còn hàng ạ.'], []), GROUNDING)).toEqual({ ok: false, reason: 'uncited_code' })
  })
  it('does not read a weight or a plain number as a price', () => {
    expect(checkReplyAgainstGrounding(reply(['Gói 100g, hộp 2 gói.']), GROUNDING)).toEqual({ ok: true })
  })
  it('refuses an empty reply', () => {
    expect(checkReplyAgainstGrounding(reply([]), GROUNDING)).toEqual({ ok: false, reason: 'empty' })
  })
})

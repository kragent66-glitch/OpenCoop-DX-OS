// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { checkReplyAgainstGrounding, filterQuickReplies } from '@/application/care/guard'
import type { CareGrounding } from '@/domain/care/grounding'

const G: CareGrounding = {
  htx_name: 'HTX Thử',
  contact: { address: 'Thái Nguyên', phone: '0912 345 678', email: null },
  shop_url: 'https://x.test/apps/tea-shop/public/TC',
  htx_url: 'https://x.test/htx/TC',
  products: [
    { code: 'P1', name: 'Chè Shan', pack: '100g', price_vnd: 120000, in_stock: true, url: 'https://x.test/apps/tea-shop/public/TC/p/1' },
    { code: 'P2', name: 'Chè Ô Long', pack: '200g', price_vnd: 1200000, in_stock: true, url: null },
  ],
  lots: [{ code: 'TC-CHE-20261110-001', commodity: 'Chè', url: 'https://x.test/q/TC-CHE-20261110-001' }],
  certificates: [{ kind: 'VIETGAP', number: 'VG-2026-001', issuer: 'Sở', expires_on: '2027-01-01' }],
}
const r = (parts: string[], cited: string[] = []) => ({ reply_parts: parts, cited })
const OK = { ok: true }

describe('care guard: prices (spec 2.2)', () => {
  it.each([
    'Giá 120.000đ ạ', 'Giá 120.000 đ', 'Giá 120000đ', 'Giá 120,000đ', 'Giá 120k', 'Giá 120 k', 'Giá 120K', 'Giá 120.000 VNĐ', 'Giá 120.000vnd',
    'Giá 120.000 đồng', 'Giá 120.000₫', 'Giá 120 nghìn', 'Giá 120 ngàn', 'Giá 120nghìn', 
    'Giá 1,2 triệu', 'Giá 1.2 triệu', 'Giá 1,2tr', 'Giá 1.200.000đ', 'Giá 1200k', 'Giá 1.200 nghìn',
  ])('accepts a grounding price written as "%s"', (text) => {
    expect(checkReplyAgainstGrounding(r([text], []), G)).toEqual(OK)
  })
  it.each([
    'Giá 50 nghìn ạ', 'Giá 50.000 đồng', 'Giá 1,5 triệu', 'Giá 0.05tr', 'Giá 50000', 'Giá chỉ 10k', 'Giá 99.000đ', 'Giá 50 ngàn', 'Giá 5 trăm nghìn',
    'Giá 119.999 đ', 'Giá năm mươi nghìn', 'Giá 2 triệu', 'Giá 50 k', 'Giá 50tr',
  ])('refuses "%s"', (text) => {
    expect(checkReplyAgainstGrounding(r([text]), G)).toEqual({ ok: false, reason: 'unknown_price' })
  })
  it('refuses a bare number of 1000 or more but allows small numbers, weights and dates', () => {
    expect(checkReplyAgainstGrounding(r(['Còn 2000 hộp']), G)).toEqual({ ok: false, reason: 'unknown_price' })
    expect(checkReplyAgainstGrounding(r(['Gói 100g, hộp 2 gói, loại 1000g, hạn 2027-01-01 hoặc 01/01/2027.']), G)).toEqual(OK)
  })
  // Deliberate limit: a self-computed total is not a grounding price, so it is refused and a person answers.
  it('refuses a self-computed total', () => {
    expect(checkReplyAgainstGrounding(r(['2 gói = 240.000đ']), G)).toEqual({ ok: false, reason: 'unknown_price' })
  })
})

describe('care guard: identifiers', () => {
  it('passes cited codes, a correct lot link and a certificate number and date', () => {
    expect(checkReplyAgainstGrounding(r(['P1 còn hàng. Truy xuất https://x.test/q/TC-CHE-20261110-001', 'VietGAP số VG-2026-001 hạn 2027-01-01.'], ['P1', 'TC-CHE-20261110-001']), G)).toEqual(OK)
  })
  it.each(['Lô TC-CHE-20261111-009 còn ạ', 'Mã LO-123 nhé', 'Lô TCCHE20261110009 ạ', 'Lô TC CHE 20261110 001', 'VietGAP số 12345-AB', 'Chứng nhận VG-2026-777'])('refuses the unknown identifier in "%s"', (text) => {
    expect(checkReplyAgainstGrounding(r([text]), G).ok).toBe(false)
  })
  it('refuses an uncited or unknown product code', () => {
    expect(checkReplyAgainstGrounding(r(['P1 còn hàng ạ']), G)).toEqual({ ok: false, reason: 'uncited_code' })
    expect(checkReplyAgainstGrounding(r(['Sản phẩm p1 còn hàng ạ']), G)).toEqual({ ok: false, reason: 'uncited_code' })
    expect(checkReplyAgainstGrounding(r(['Có P9 ạ'], ['P1']), G)).toEqual({ ok: false, reason: 'unknown_code' })
    expect(checkReplyAgainstGrounding(r(['Dạ có'], ['P9']), G)).toEqual({ ok: false, reason: 'unknown_code' })
  })
})

describe('care guard: links, phones, account numbers, marks', () => {
  it('accepts grounding links and the contact phone', () => {
    expect(checkReplyAgainstGrounding(r(['Đặt tại https://x.test/apps/tea-shop/public/TC hoặc gọi 0912 345 678.']), G)).toEqual(OK)
    expect(checkReplyAgainstGrounding(r(['Gọi 0912345678 nhé', 'Trang HTX https://x.test/htx/TC.']), G)).toEqual(OK)
  })
  it('compares a link without its care reference, and the reference does not excuse a foreign link', () => {
    const ref = 'care=3f2b1c2e-8a5d-4c1b-9d57-0c8e8b0a1f11'
    expect(checkReplyAgainstGrounding(r([`Đặt tại https://x.test/apps/tea-shop/public/TC?${ref}.`]), G)).toEqual(OK)
    expect(checkReplyAgainstGrounding(r([`Đặt tại https://x.test/apps/tea-shop/public/TC?a=1&${ref}`]), G)).toEqual({ ok: false, reason: 'unknown_link' })
    expect(checkReplyAgainstGrounding(r([`Đặt tại https://evil.example/pay?${ref}`]), G)).toEqual({ ok: false, reason: 'unknown_link' })
  })
  it.each(['Thanh toán tại https://evil.example/thanh-toan', 'Xem www.evil.example/pay', 'Vào evil.com nhé', 'Xem https://x.test/other'])('refuses a foreign link in "%s"', (text) => {
    expect(checkReplyAgainstGrounding(r([text]), G)).toEqual({ ok: false, reason: 'unknown_link' })
  })
  it.each(['Gọi 0987 654 321', 'Chuyển khoản 1234567890 nhé', 'Số tài khoản 0123.4567.89'])('refuses a phone or account number in "%s"', (text) => {
    expect(checkReplyAgainstGrounding(r([text]), G)).toEqual({ ok: false, reason: 'unknown_number' })
  })
  it('refuses the redaction mark and an empty or blank reply', () => {
    expect(checkReplyAgainstGrounding(r(['Gọi [đã ẩn] nhé']), G)).toEqual({ ok: false, reason: 'redacted' })
    expect(checkReplyAgainstGrounding(r([]), G)).toEqual({ ok: false, reason: 'empty' })
    expect(checkReplyAgainstGrounding(r(['  ', 'ok']), G)).toEqual({ ok: false, reason: 'empty' })
  })
})

describe('quick replies', () => {
  it('drops the ones that break the rules', () => {
    expect(filterQuickReplies(['Báo giá P1', 'Giá 10k nhé', 'Cảm ơn', 'https://evil.example'], G)).toEqual(['Báo giá P1', 'Cảm ơn'])
  })
})

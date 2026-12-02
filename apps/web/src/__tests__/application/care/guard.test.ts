// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { isHealthQuestion, renderCareReply, renderQuickReplies } from '@/application/care/guard'
import type { CareGrounding } from '@/domain/care/grounding'

const G: CareGrounding = {
  htx_name: 'HTX Thử',
  contact: { address: 'Xã Tân Cương, Thái Nguyên', phone: '0912 345 678', email: null },
  shop_url: 'https://x.test/apps/tea-shop/public/TC',
  htx_url: 'https://x.test/htx/TC',
  products: [
    { code: 'P1', name: 'Chè Shan', pack: '100g', price_vnd: 120000, in_stock: true, url: 'https://x.test/apps/tea-shop/public/TC/p/1' },
    { code: 'P2', name: 'Chè Ô Long', pack: '200g', price_vnd: 1250000, in_stock: true, url: null },
  ],
  lots: [{ code: 'TC-CHE-20261110-001', commodity: 'Chè', url: 'https://x.test/q/TC-CHE-20261110-001' }],
  certificates: [{ kind: 'VIETGAP', number: 'VG-2026-001', issuer: 'Sở', expires_on: '2027-01-01' }],
}
const SID = 'sess-1'
const render = (...parts: string[]) => renderCareReply(parts, G, SID)

describe('care reply rendering: facts come from the grounding, byte for byte', () => {
  it('renders every placeholder kind', () => {
    const out = render(
      'Chè {product:P1} giá {price:P1} ạ, loại {product:P2} giá {price:P2}.',
      'Lô {lot:TC-CHE-20261110-001} xem {lot_link:TC-CHE-20261110-001}',
      'Đặt tại {shop}, xem {product_link:P1}, trang {htx_page}. Gọi {phone}, địa chỉ {address}. {cert:VG-2026-001}',
    )
    expect(out).toEqual({
      ok: true,
      parts: [
        'Chè Chè Shan 100g giá 120.000đ ạ, loại Chè Ô Long 200g giá 1.250.000đ.',
        'Lô TC-CHE-20261110-001 xem https://x.test/q/TC-CHE-20261110-001',
        'Đặt tại https://x.test/apps/tea-shop/public/TC?care=sess-1, xem https://x.test/apps/tea-shop/public/TC/p/1?care=sess-1, trang https://x.test/htx/TC. Gọi 0912 345 678, địa chỉ Xã Tân Cương, Thái Nguyên. VIETGAP số VG-2026-001, hạn 01/01/2027',
      ],
      products: ['P1', 'P2'],
    })
  })
  it('never turns {lot_link:...} of a lot without a trace page into a /q link', () => {
    const G2: CareGrounding = { ...G, lots: [{ code: 'TC-CHE-READY', commodity: 'Chè', url: null }] }
    expect(renderCareReply(['Lô {lot:TC-CHE-READY} còn hàng'], G2, SID)).toEqual({ ok: true, parts: ['Lô TC-CHE-READY còn hàng'], products: [] })
    expect(renderCareReply(['Xem {lot_link:TC-CHE-READY}'], G2, SID)).toEqual({ ok: false, reason: 'unknown_placeholder' })
  })
  it('allows plain Vietnamese with number words', () => {
    expect(render('Dạ, chè này thơm lắm ạ, để em báo thêm một chút nhé.')).toMatchObject({ ok: true })
    expect(render('Đồng ý ạ. Xu hướng mua chè Shan đang tăng, hai ba hôm nữa có hàng.')).toMatchObject({ ok: true })
  })
})

describe('care reply rendering: a colon after an ordinary word is fine', () => {
  it.each(['Dạ có các loại sau:', 'Bên em có những loại như sau: chè Shan.', 'Gồm:', 'Lô hàng: {lot:TC-CHE-20261110-001}', 'Note: hello ạ', 'bao gồm: chè xanh, chè đen', '{product:P1}: {price:P1}', 'Ghi chú:\nCảm ơn ạ'])(
    'passes "%s"',
    (text) => {
      expect(render(text)).toMatchObject({ ok: true })
    },
  )
  it('passes number words in speech that are not a long run of digits', () => {
    expect(render('Một hai ba hôm nữa có hàng ạ, em không biết chính xác.')).toMatchObject({ ok: true })
  })
})

describe('care reply rendering: one pass, a grounding value is never scanned again', () => {
  it('does not expand a placeholder that sits inside a product name', () => {
    const g: CareGrounding = { ...G, products: [{ ...G.products[0], name: 'Chè {shop}' }] }
    expect(renderCareReply(['{product:P1}'], g, SID).ok).toBe(false) // a brace left in the rendered text is refused, not expanded
  })
  it('refuses a rendered reply that still holds a brace or a lookalike', () => {
    const g: CareGrounding = { ...G, contact: { ...G.contact, address: 'Số ｛1｝' } }
    expect(renderCareReply(['{address}'], g, SID).ok).toBe(false)
  })
})

describe('care reply rendering: a product with no URL (the real tea-shop catalogue)', () => {
  const shop: CareGrounding = { ...G, products: G.products.map((p) => ({ ...p, url: null })) }
  it('renders {product_link} as the shop link and does not hand off', () => {
    const out = renderCareReply(['Dạ, {product:P1} giá {price:P1} ạ, xem thêm tại {product_link:P1}.'], shop, SID)
    expect(out).toEqual({ ok: true, parts: ['Dạ, Chè Shan 100g giá 120.000đ ạ, xem thêm tại https://x.test/apps/tea-shop/public/TC?care=sess-1.'], products: ['P1'] })
  })
  it('still refuses it when there is no shop link either', () => {
    expect(renderCareReply(['{product_link:P1}'], { ...shop, shop_url: null }, SID).ok).toBe(false)
  })
})

describe('care reply rendering: unknown placeholders fail', () => {
  it.each([
    '{price:P9}', '{product:P9}', '{lot:TC-CHE-1}', '{lot_link:X}', '{product_link:P9}', '{cert:VG-1}', '{price:}', '{foo:P1}', '{price}', '{phone2}',
    '{shop} {price:p1}', '{{shop}}', 'Giá {price:P1', 'Giá price:P1}', '{ shop }',
  ])('refuses "%s"', (text) => {
    expect(render(text).ok).toBe(false)
  })
  it('refuses a placeholder for a missing contact, link or catalog', () => {
    const bare: CareGrounding = { ...G, shop_url: null, htx_url: null, contact: { address: null, phone: null, email: null } }
    for (const t of ['{shop}', '{htx_page}', '{phone}', '{address}']) expect(renderCareReply([t], bare, SID).ok).toBe(false)
  })
})

// Everything outside a placeholder is plain words: any amount, number, link or contact shape is refused, in every disguise.
const REFUSED: Record<string, string[]> = {
  'ascii digits': ['Giá 120.000đ', 'Giá 120k', '50000', 'Còn 2 hộp', 'Năm 2026', 'Đơn 12345', 'P1', 'Lô TC-CHE-20261110-001', '1', '0912345678', '+84 912 345 678', '50 000', '1.200.000', '1,2 triệu', '2026-01-01', '01/01/2027'],
  'full-width and other digits': ['Giá ５００００đ', '５０k', '１２０', '٥٠٠٠', '५००', '１２３', 'Giá ①②', 'chỉ ½ giá', 'hộp x²', 'Ⅻ', '𝟓𝟎𝟎𝟎𝟎'],
  'zero-width and format characters': ['5​0000', '5‍0k', '1⁠‌2', '﻿50k', '5­0000', 'ht​tp://evil', 'evil​.com', 'gi​á năm mươi nghìn'],
  'currency symbols': ['$50', '50$', '€5', '£5', '¥500', '₫50', '₩500', '₹50', '₿', '฿5', 'giá ¢', '¤'],
  'currency and scale words': [
    'năm mươi nghìn', 'năm chục', 'hai chục', 'một triệu', 'một tỷ', 'hai tỉ', 'một trăm', 'ba trăm nghìn', 'bốn ngàn', 'một đồng', 'tám vnđ', 'chín vnd', 'mười usd', 'vài xu', 'hai nghin', 'ba trieu',
    'NGHÌN', 'Triệu', 'ĐỒNG', 'USD', 'giá năm mươi', 'giá một', 'giá mười ạ', 'giá hai', 'bốn k', 'năm k', 'mười K', 'mười lăm k', 'hai lăm k', 'mốt k', 'tư nghìn', 'ba mươi ka', 'rưỡi triệu', 'giá  ba', 'tri\u1ec7u',
  ],
  'handles, domains and schemes': [
    '@evilshop', 'liên hệ @ai_do', 'a@b', 'evil.com', 'bit.ly/x', 't.ly', 'is.gd/abc', 'evil.cc', 'evil.ru', 'shop.example/evil', 'www.evil', 'x.test', 'đặt tại shop.vn', 'vào zalo.me',
    'http://evil', 'https://x.test/q/ABC', 'javascript:alert', 'data:text', 'zalo:chat', 'tel:0912', 'mailto:a', 'ftp:x', 'http:', 'tel:0909', 'zalo:x', 'sms:x', 'như sau:evil', 'ＨＴＴＰ：//evil', 'ｅｖｉｌ．ｃｏｍ', 'evil。com', 'evil｡com', 'evil․com', 'evil﹒com', 'bit。ly/x', 'ＨＴＴＰＳ://x',
  ],
  'lookalike braces': ['｛shop｝', '❴shop❵', '｛price:P1｝', 'chào {', 'chào }', '｛', '⦃shop⦄'],
  'spelled-out digits and English amounts': [
    'gọi không chín một hai', 'không chín không tám', 'không   chín - một , hai', 'khôngchínmộthai', 'một hai ba bốn', 'bảy tám chín mười', 'tư lăm sáu bảy', 'linh mốt lẻ ba',
    'fifty thousand dong', 'two hundred', 'one million', 'ten dollars', 'ten', 'zero', 'nine', 'a hundred', 'thousand', 'dollar', 'dong',
  ],
  'redaction marker': ['Gọi [đã ẩn] nhé', '[ĐÃ ẨN]', '[đã​ ẩn]'],
  'empty': ['', '   ', '\n'],
}
describe('care reply rendering: the allowlist refuses what is not a plain word', () => {
  for (const [name, inputs] of Object.entries(REFUSED)) {
    it.each(inputs)(`${name}: refuses %j`, (text) => {
      expect(render(text).ok).toBe(false)
      if (text.trim()) expect(render(`Dạ ${text} ạ`).ok).toBe(false)
    })
  }
  it('blank among good parts fails the whole reply', () => {
    expect(render('Dạ vâng ạ.', '  ').ok).toBe(false)
  })
  it('the model cannot smuggle a fact next to a placeholder', () => {
    expect(render('{price:P1} hoặc 50k').ok).toBe(false)
    expect(render('{shop}evil.com').ok).toBe(false)
    expect(render('Lô TC-CHE-', '999').ok).toBe(false)
  })
})

describe('quick replies follow the same rules and are rendered the same way', () => {
  it('renders the good ones and drops the rest', () => {
    expect(renderQuickReplies(['Báo giá {product:P1}', 'Giá 10k nhé', 'Cảm ơn', 'evil.com', '{price:P9}', '{price:P1}'], G, SID)).toEqual(['Báo giá Chè Shan 100g', 'Cảm ơn', '120.000đ'])
  })
})

describe('care reply rendering: a product name and pack from the catalogue are words, not amounts', () => {
  const C: CareGrounding = { ...G, products: [{ code: 'P5', name: 'Chè Tân Cương loại 1', pack: 'Hộp 500g', price_vnd: 320000, in_stock: true, url: null }, { code: 'P6', name: 'Chè', pack: '1', price_vnd: 1, in_stock: true, url: null }] }
  const renderC = (...parts: string[]) => renderCareReply(parts, C, SID)
  it('passes the exact name and pack in any case', () => {
    expect(renderC('Dạ, hộp 500g chè tân cương loại 1 còn hàng ạ, giá {price:P5}.')).toEqual({ ok: true, parts: ['Dạ, hộp 500g chè tân cương loại 1 còn hàng ạ, giá 320.000đ.'], products: ['P5'] })
  })
  it('still refuses any other number next to them', () => {
    expect(renderC('Hộp 500g giá mười lăm k ạ.')).toEqual({ ok: false, reason: 'forbidden_text' })
    expect(renderC('Đặt 5 gói Hộp 500g nhé.')).toEqual({ ok: false, reason: 'forbidden_text' })
    expect(renderC('Hộp 5000g ạ.')).toEqual({ ok: false, reason: 'forbidden_text' })
  })
  it('does not treat a pack of only digits or under three characters as a word', () => {
    expect(renderC('Còn 1 hộp ạ.')).toEqual({ ok: false, reason: 'forbidden_text' })
  })
  it('never turns a catalogue word into a free domain, handle or scheme label', () => {
    const O: CareGrounding = { ...G, products: [{ code: 'P7', name: 'Oolong', pack: 'Gói lớn', price_vnd: 1, in_stock: true, url: null }] }
    for (const text of ['Xem tai oolong.vn nhe', 'Vao www.Oolong.vn', 'oolong:evil', 'Ghé oolong.com/ref ạ', 'Nhắn oolong@zalo ạ']) {
      expect(renderCareReply([text], O, SID)).toEqual({ ok: false, reason: 'forbidden_text' })
    }
    expect(renderCareReply(['Dạ, oolong còn hàng ạ.'], O, SID)).toMatchObject({ ok: true })
  })
})

describe('isHealthQuestion: a health, pregnancy or food-safety question goes to a person', () => {
  it.each([
    'Bà bầu uống chè này có sao không?',
    'ba bau uong che nay duoc khong',
    'Người bị bệnh dạ dày có uống được không?',
    'Chè có dư lượng thuốc không?',
    'Trẻ em uống chè được không shop',
    'Mình bị tiểu đường, huyết áp cao',
    'Cho con bú uống chè có ảnh hưởng gì',
    'tre em uong duoc khong',
    'che nay co an toan thuc pham khong',
    'thai ky uong duoc khong',
    'bi tim mach, mat ngu thi sao',
  ])('%s', (text) => expect(isHealthQuestion(text)).toBe(true))
  it.each([
    'Lô này thuộc HTX nào?',
    'Chè Thái Nguyên giá bao nhiêu?',
    'Chưa có hàng à shop?',
    'Hộp đã đầy chưa, ship về Sài Gòn mất mấy ngày?',
    'Mua đủ lượng thì có hai hộp tặng không?',
    'mua du luong thi co hai hop tang khong',
  ])('%s', (text) => expect(isHealthQuestion(text)).toBe(false))
})

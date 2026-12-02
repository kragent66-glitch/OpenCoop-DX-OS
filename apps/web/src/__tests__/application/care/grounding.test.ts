// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CareGroundingBuilder, safePluginUrl, type CareGroundingSource } from '@/application/care/grounding'

const source = (over: Partial<CareGroundingSource> = {}): CareGroundingSource => ({
  profile: async () => ({ name: 'HTX Thử', address: 'Thái Nguyên', phone: '0900', email: null }),
  lots: async () => [{ code: 'TC-CHE-20261110-001', commodity: 'Chè', status: 'QR_EXPORTED' }],
  certificates: async () => [{ kind: 'VIETGAP', number: 'VG-1', issuer: 'Sở', expires_on: '2027-01-01' }],
  catalog: async () => ({ shop_url: '/apps/tea-shop/public/TC', products: [{ code: 'P1', name: 'Chè', pack: '100g', price_vnd: 1000, in_stock: true }] }),
  ...over,
})

describe('CareGroundingBuilder', () => {
  it('collects the catalog, lots with trace links, valid certificates and contact', async () => {
    const g = await new CareGroundingBuilder(source(), 'https://x.test', () => '2026-12-02').build('TC')
    expect(g.products[0]).toMatchObject({ code: 'P1', price_vnd: 1000, url: null })
    expect(g.lots[0].url).toBe('https://x.test/q/TC-CHE-20261110-001')
    expect(g.certificates).toHaveLength(1)
    expect(g.contact.address).toBe('Thái Nguyên')
  })
  it('gives a trace link to a QR_EXPORTED lot only, a READY lot stays in the list without one', async () => {
    const lots = async () => [
      { code: 'TC-CHE-1', commodity: 'Chè', status: 'READY' },
      { code: 'TC-CHE-2', commodity: 'Chè', status: 'QR_EXPORTED' },
    ]
    const g = await new CareGroundingBuilder(source({ lots }), 'https://x.test', () => '2026-12-02').build('TC')
    expect(g.lots).toEqual([
      { code: 'TC-CHE-1', commodity: 'Chè', url: null },
      { code: 'TC-CHE-2', commodity: 'Chè', url: 'https://x.test/q/TC-CHE-2' },
    ])
  })
  it('makes a shop path absolute with the public origin', async () => {
    expect((await new CareGroundingBuilder(source(), 'https://x.test', () => '2026-12-02').build('TC')).shop_url).toBe('https://x.test/apps/tea-shop/public/TC')
  })
  it('degrades to no catalog when the tea-shop is absent or its read fails, and the rest still builds', async () => {
    for (const catalog of [async () => null, async () => { throw new Error('down') }]) {
      const g = await new CareGroundingBuilder(source({ catalog }), '', () => '2026-12-02').build('TC')
      expect(g.products).toEqual([])
      expect(g.shop_url).toBeNull()
      expect(g.lots).toHaveLength(1)
    }
  })
})

describe('safePluginUrl', () => {
  it('keeps http(s) links to the platform origin under /apps/ and drops the rest', () => {
    expect(safePluginUrl('/apps/tea-shop/public/TC', 'https://x.test')).toBe('https://x.test/apps/tea-shop/public/TC')
    expect(safePluginUrl('https://x.test/apps/tea-shop/p/1', 'https://x.test')).toBe('https://x.test/apps/tea-shop/p/1')
    for (const bad of ['https://evil.example/apps/x', 'javascript:alert(1)', '//evil.example/apps/x', '/other/path', 'data:text/html,x', null]) {
      expect(safePluginUrl(bad, 'https://x.test')).toBeNull()
    }
  })
  it('the builder drops a foreign shop link and product link', async () => {
    const catalog = async () => ({ shop_url: 'https://evil.example/apps/x', products: [{ code: 'P1', name: 'Chè', pack: '100g', price_vnd: 1000, in_stock: true, url: 'javascript:x' }] })
    const g = await new CareGroundingBuilder(source({ catalog }), 'https://x.test', () => '2026-12-02').build('TC')
    expect(g.shop_url).toBeNull()
    expect(g.products[0].url).toBeNull()
    expect(g.htx_url).toBe('https://x.test/htx/TC')
  })
})

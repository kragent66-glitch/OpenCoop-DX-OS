// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { DEMO_COOPERATIVES } from '../../../prisma/demo-cooperatives'
import { PACK_IDS } from '@/domain/packs/packs'

const byCode = (code: string) => DEMO_COOPERATIVES.find((c) => c.code === code)

describe('demo cooperatives of the seed', () => {
  it('keeps the tea pack on TC', () => {
    expect(byCode('TC')?.enabledPacks).toEqual(['tea-core'])
  })

  it('keeps the tea pack on LB', () => {
    expect(byCode('LB')?.enabledPacks).toEqual(['tea-core'])
  })

  it('adds ST, a shrimp cooperative, with no pack', () => {
    expect(byCode('ST')).toMatchObject({ name: 'HTX Nuôi Tôm Sóc Trăng', cropTypes: ['Tôm thẻ chân trắng'], enabledPacks: [] })
  })

  it('adds BT, a dragon fruit cooperative, with no pack', () => {
    expect(byCode('BT')).toMatchObject({ name: 'HTX Thanh Long Hàm Thuận Nam', cropTypes: ['Thanh long ruột trắng'], enabledPacks: [] })
  })

  it('has exactly TC, LB, ST and BT', () => {
    expect(DEMO_COOPERATIVES.map((c) => c.code).sort()).toEqual(['BT', 'LB', 'ST', 'TC'])
  })

  it('names only packs that exist', () => {
    for (const c of DEMO_COOPERATIVES) for (const pack of c.enabledPacks) expect(PACK_IDS).toContain(pack)
  })

  it('uses distinct ids and phones', () => {
    expect(new Set(DEMO_COOPERATIVES.map((c) => c.id)).size).toBe(4)
    expect(new Set(DEMO_COOPERATIVES.map((c) => c.phone)).size).toBe(4)
  })
})

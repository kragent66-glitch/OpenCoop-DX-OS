// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The demo cooperatives of seed.ts: profile and industry packs only (households and parcels stay in seed.ts).
// TC and LB are tea cooperatives and keep `tea-core`; ST is the shrimp cooperative of the second industry and BT the dragon fruit
// cooperative of the third (miniapps/dragon-fruit); neither has a pack.
export interface DemoCooperative {
  id: string
  code: string
  name: string
  address: string
  phone: string
  cropTypes: string[]
  enabledPacks: string[]
}

const TEA_CROPS = ['Chè Trung du', 'Chè LDP1', 'Chè Kim Tuyên']

export const DEMO_COOPERATIVES: DemoCooperative[] = [
  {
    id: 'htx_tc',
    code: 'TC',
    name: 'HTX Chè Tân Cương',
    address: 'Xã Tân Cương, TP. Thái Nguyên, Tỉnh Thái Nguyên',
    phone: '0900100000',
    cropTypes: TEA_CROPS,
    enabledPacks: ['tea-core'],
  },
  {
    id: 'htx_lb',
    code: 'LB',
    name: 'HTX Chè La Bằng',
    address: 'Xã La Bằng, Huyện Đại Từ, Tỉnh Thái Nguyên',
    phone: '0900200000',
    cropTypes: TEA_CROPS,
    enabledPacks: ['tea-core'],
  },
  {
    id: 'htx_st',
    code: 'ST',
    name: 'HTX Nuôi Tôm Sóc Trăng',
    address: 'Xã Long Phú, Huyện Long Phú, Tỉnh Sóc Trăng',
    phone: '0900300000',
    cropTypes: ['Tôm thẻ chân trắng'],
    enabledPacks: [],
  },
  {
    id: 'htx_bt',
    code: 'BT',
    name: 'HTX Thanh Long Hàm Thuận Nam',
    address: 'Xã Hàm Minh, Huyện Hàm Thuận Nam, Tỉnh Bình Thuận',
    phone: '0900400000',
    cropTypes: ['Thanh long ruột trắng'],
    enabledPacks: [],
  },
]

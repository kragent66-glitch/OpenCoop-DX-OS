/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET } from '@/app/01/[gtin]/10/[lot_code]/route'
import { loadPublicPageData } from '@/app/q/[lot_code]/public-page-data'

jest.mock('@/app/q/[lot_code]/public-page-data', () => ({ loadPublicPageData: jest.fn() }))

const GTIN = '4006381333931'
const call = (gtin: string, lot: string, init: { accept?: string; query?: string } = {}) =>
  GET(new Request(`http://dx.test/01/${gtin}/10/${lot}${init.query ?? ''}`, { headers: init.accept ? { accept: init.accept } : {} }), { params: Promise.resolve({ gtin, lot_code: lot }) })
const trace = (status: string) => ({ trace: { lot_code: 'L1', status, total_weight_kg: 5, created_at: new Date(), packaging_date: null, htx_name: null, batches: [], parcels: [], journal_summaries: [], certificate_keys: [] } })

beforeEach(() => (loadPublicPageData as jest.Mock).mockReset())

test('a bad check digit is 400', async () => {
  expect((await call('4006381333932', 'L1')).status).toBe(400)
})

test('a browser is redirected 307 to the public page', async () => {
  const res = await call(GTIN, 'TC-CHE-A3-001', { accept: 'text/html' })
  expect(res.status).toBe(307)
  // Relative: behind the gateway the server's own URL is its bind address (0.0.0.0:3000), not the host the phone used.
  expect(res.headers.get('location')).toBe('/q/TC-CHE-A3-001')
})

test('EPCIS JSON-LD on Accept or ?format=epcis, for an exported lot only', async () => {
  ;(loadPublicPageData as jest.Mock).mockResolvedValue(trace('QR_EXPORTED'))
  const byAccept = await call(GTIN, 'L1', { accept: 'application/ld+json' })
  expect(byAccept.headers.get('content-type')).toBe('application/ld+json')
  expect((await byAccept.json()).type).toBe('EPCISDocument')
  expect((await call(GTIN, 'L1', { query: '?format=epcis' })).status).toBe(200)

  ;(loadPublicPageData as jest.Mock).mockResolvedValue(trace('READY'))
  expect((await call(GTIN, 'L1', { query: '?format=epcis' })).status).toBe(404)
  ;(loadPublicPageData as jest.Mock).mockResolvedValue(null)
  expect((await call(GTIN, 'L1', { query: '?format=epcis' })).status).toBe(404)
})

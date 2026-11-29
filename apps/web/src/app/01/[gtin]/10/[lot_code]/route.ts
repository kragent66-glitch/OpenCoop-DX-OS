// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { isValidGtin, toEpcisDocument } from '@/domain/standards/epcis-ngsi'
import { loadPublicPageData } from '@/app/q/[lot_code]/public-page-data'
import { resolveBaseUrlFromHeaders } from '@/lib/url-helpers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GS1 Digital Link (TCVN 13274): /01/<GTIN>/10/<lot>. The GTIN is the one printed on the label and is not stored here.
 * Browsers go to the public trace page; EPCIS 2.0 JSON-LD only on `Accept: application/ld+json` or `?format=epcis`.
 */
export async function GET(request: Request, context: { params: Promise<{ gtin: string; lot_code: string }> }) {
  const { gtin, lot_code } = await context.params
  if (!isValidGtin(gtin)) {
    return NextResponse.json({ error: { code: 'INVALID_GTIN', message: 'GTIN không hợp lệ: sai độ dài hoặc sai số kiểm tra.' } }, { status: 400 })
  }
  const url = new URL(request.url)
  const wantsEpcis = url.searchParams.get('format') === 'epcis' || (request.headers.get('accept') ?? '').includes('application/ld+json')
  // A relative Location: request.url carries the server's bind address (0.0.0.0:3000) behind the gateway, not the public host.
  if (!wantsEpcis) return new NextResponse(null, { status: 307, headers: { Location: `/q/${encodeURIComponent(lot_code)}` } })

  const data = await loadPublicPageData(lot_code)
  // Same rule as the public QR: only a lot whose QR was exported is published.
  if (!data || data.trace.status !== 'QR_EXPORTED') {
    return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy lô công khai.' } }, { status: 404 })
  }
  return new NextResponse(JSON.stringify(toEpcisDocument(data.trace, gtin, resolveBaseUrlFromHeaders(request.headers, process.env.NEXT_PUBLIC_BASE_URL))), {
    status: 200,
    headers: { 'Content-Type': 'application/ld+json' },
  })
}

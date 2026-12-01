/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { dynamic, GET } from '@/app/api/health/route'

describe('GET /api/health', () => {
  it('opts out of static route caching', () => {
    expect(dynamic).toBe('force-dynamic')
  })

  it('returns 200 with status ok and a fresh ISO timestamp', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ok')
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false)
  })
})

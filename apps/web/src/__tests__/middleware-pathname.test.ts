/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

jest.mock('@/auth', () => ({ auth: jest.fn((handler: unknown) => handler) }))

import middleware from '@/middleware'
import { PATHNAME_HEADER } from '@/domain/packs/pack-paths'

const FORWARDED = `x-middleware-request-${PATHNAME_HEADER}`

function run(path: string, clientHeader?: string) {
  const url = new URL(`http://localhost${path}`)
  const headers = new Headers(clientHeader ? { [PATHNAME_HEADER]: clientHeader } : {})
  const req = { auth: { user: { role: 'manager', roles: ['manager'] } }, nextUrl: url, url: url.href, headers }
  return (middleware as unknown as (r: unknown) => Response)(req)
}

describe('middleware path header', () => {
  test('forwards the request path', () => {
    expect(run('/manager/leaf-tickets').headers.get(FORWARDED)).toBe('/manager/leaf-tickets')
  })

  test('replaces a client-sent value', () => {
    expect(run('/manager/leaf-tickets', '/api/notifications').headers.get(FORWARDED)).toBe('/manager/leaf-tickets')
  })

  test('forwards the path of an API call too', () => {
    expect(run('/api/leaf-tickets', '/manager/dashboard').headers.get(FORWARDED)).toBe('/api/leaf-tickets')
  })
})

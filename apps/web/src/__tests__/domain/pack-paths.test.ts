// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PATHNAME_HEADER, TEA_API, packForPath } from '@/domain/packs/pack-paths'
import { menuFor } from '@/lib/navigation/role-menus'

describe('packForPath', () => {
  test.each([
    ['/manager/leaf-tickets'],
    ['/manager/leaf-tickets/123'],
    ['/api/leaf-tickets'],
    ['/api/leaf-tickets/abc/void'],
    ['/officer/households/9/soil-health'],
    ['/manager/households/x'],
    ['/api/households'],
    ['/api/farm/parcels'],
    ['/farmer/handbook'],
    ['/accountant/weighing'],
  ])('%s is a tea path', (path) => expect(packForPath(path)).toBe('tea-core'))

  // The shared household list and its API are core for every cooperative (spec §4.1).
  test.each([
    ['/manager/households'],
    ['/officer/households'],
    ['/officer/households/'],
    ['/api/farm/households'],
    ['/api/farm/households/abc'],
    ['/manager/dashboard'],
    ['/manager/apps/shrimp-farm'],
    ['/manager/members'],
    ['/farmer/leaf'],
    ['/api/internal/agent/runs'],
    ['/api/platform/htx'],
    ['/api/notifications'],
    ['/api/apps'],
    ['/q/ABC'],
    ['/htx/TC'],
    ['/01/893/21/1'],
    ['/apps/shrimp-farm/x'],
    ['/constructor/x'],
    ['/'],
  ])('%s is not pack-scoped', (path) => expect(packForPath(path)).toBeNull())

  test('the header name is fixed', () => expect(PATHNAME_HEADER).toBe('x-dxos-pathname'))
})

const APP = join(__dirname, '..', '..', 'app')
const dirs = (path: string) => readdirSync(path).filter((name) => statSync(join(path, name)).isDirectory() && !name.startsWith('_') && !name.startsWith('('))

// A page or API directory that is neither a tea path nor listed here fails the coverage test: decide it when adding it.
const CORE_PAGES = [
  'apps', 'dashboard', 'profile', 'notifications', 'bulletin', 'bulletin-notifications', 'chat', 'ai', 'documents', 'members', 'app-store',
]
const CORE_API = [
  'agent', 'app-store', 'auth', 'banks', 'bulletin', 'chatbot', 'debug', 'dev-login', 'documents', 'geocode', 'health', 'htx', 'internal',
  'iot', 'mcp', 'members', 'notifications', 'platform', 'profile', 'public', 'register', 'search', 'session',
  'staff-tasks', 'telegram', 'tts', 'weather', 'ngsi-ld',
]

describe('coverage against the real directory tree', () => {
  test.each(['manager', 'officer', 'farmer', 'accountant'])('every %s page directory is core or tea', (role) => {
    const coreHrefs = menuFor(role as 'manager', []).map((entry) => entry.href)
    for (const dir of dirs(join(APP, role))) {
      const href = `/${role}/${dir}`
      const known = CORE_PAGES.includes(dir) || coreHrefs.includes(href) || packForPath(href) === 'tea-core'
      expect({ href, known }).toEqual({ href, known: true })
    }
  })

  test('every tea menu entry maps to the tea pack', () => {
    for (const role of ['manager', 'officer', 'farmer', 'accountant'] as const) {
      for (const entry of menuFor(role, ['tea-core']).filter((item) => item.pack)) expect(packForPath(entry.href)).toBe('tea-core')
    }
  })

  test('every top-level API directory is tea or core', () => {
    for (const dir of dirs(join(APP, 'api'))) {
      expect({ dir, known: TEA_API.includes(dir) || CORE_API.includes(dir) }).toEqual({ dir, known: true })
    }
  })

  test('every tea API entry is a real directory', () => {
    const real = dirs(join(APP, 'api'))
    for (const dir of TEA_API) expect(real).toContain(dir)
  })
})

describe('menus and the path table agree both ways', () => {
  const ROLES = ['manager', 'officer', 'farmer', 'accountant'] as const
  test.each(ROLES)('every core %s entry maps to no pack', (role) => {
    for (const entry of menuFor(role, [])) expect({ href: entry.href, pack: packForPath(entry.href) }).toEqual({ href: entry.href, pack: null })
  })
  test.each(ROLES)('every tea %s entry maps to the tea pack', (role) => {
    for (const entry of menuFor(role, ['tea-core']).filter((item) => item.pack === 'tea-core')) {
      expect({ href: entry.href, pack: packForPath(entry.href) }).toEqual({ href: entry.href, pack: 'tea-core' })
    }
  })
})

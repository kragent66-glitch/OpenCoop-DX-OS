// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { PackId } from './packs'

/** Request header the middleware sets to the path being called; layouts and requireTenant read it. */
export const PATHNAME_HEADER = 'x-dxos-pathname'

/** First path segment under each role area that belongs to the tea pack: the menu entries plus the pages that hang under them. */
const TEA_PAGES: Record<string, readonly string[]> = {
  manager: [
    'schedule', 'journal-approve', 'farm-zones', 'pesticides', 'leaf-prices', 'leaf-tickets', 'inputs', 'settlements',
    'sales', 'reports', 'processing', 'certificates', 'lots', 'partner-map', 'zalo', 'households', 'partners', 'zones',
  ],
  officer: ['schedule', 'farm-zones', 'households', 'journal', 'processing', 'certificates', 'lots', 'diseases', 'pesticides'],
  farmer: ['schedule', 'journal', 'ledger', 'diagnosis', 'handbook', 'leaf-tickets', 'settlements'],
  accountant: ['weighing', 'leaf-tickets', 'inputs', 'settlements', 'sales', 'reports'],
}

/** Directories under /api that serve the tea pack. Everything else under /api is core. */
export const TEA_API: readonly string[] = [
  'certificates', 'cycles', 'diagnosis', 'disease-labels', 'dry-stock', 'farm', 'households', 'input-advances', 'input-items',
  'journal', 'leaf-grades', 'leaf-prices', 'leaf-tickets', 'ledger', 'lineage', 'lot', 'lots', 'market-data', 'officer',
  'parcels', 'partners', 'pesticides', 'processing-batches', 'reports', 'sales', 'schedule', 'seed-farmer', 'settlements', 'zalo',
]

/** The household list page and its API are core for every cooperative; a household's tea detail pages stay tea (spec §4.1). */
export const CORE_PATHS: readonly RegExp[] = [/^\/(manager|officer)\/households\/?$/, /^\/api\/farm\/households(\/[^/]+)?\/?$/]

/** The pack a path belongs to, or null for a core, public, internal or platform path. */
export function packForPath(pathname: string): PackId | null {
  if (CORE_PATHS.some((pattern) => pattern.test(pathname))) return null
  const [, first, second] = pathname.split('/')
  if (first === 'api') return TEA_API.includes(second) ? 'tea-core' : null
  return Object.hasOwn(TEA_PAGES, first) && TEA_PAGES[first].includes(second) ? 'tea-core' : null
}

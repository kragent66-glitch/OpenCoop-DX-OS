// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createGatewayReader, type GatewayDeps } from '@/application/apps/app-feed'
import type { InstalledApp } from '@/domain/entities/installed-app'
import { isMergedIntoCore } from '@/application/apps/app-store.usecase'
import type { AppRole } from '@/lib/apps/app-nav'
import { isLabsEnabled } from '@/lib/labs'
import { logger } from '@/lib/logger'
import { UNSAFE_SEGMENT } from '@/lib/apps/unsafe-segment'

export interface AppCard {
  appId: string
  appName: string
  label: string
  value: string
  unit?: string
  status: 'ok' | 'warn' | 'alert'
  /** A path of the shell, `/<role>/apps/<id>/...`; absent when the card is not a link. */
  href?: string
}

/** What an app's card answer may say, before the app and the role are known. */
type ParsedCard = Omit<AppCard, 'appId' | 'appName'>

/** Cards of one dashboard of one app for the caller; any failure is no card. */
export type CardFetcher = (app: InstalledApp, path: string, role: AppRole, htxCode: string) => Promise<AppCard[]>

const MAX_CARDS = 12
const MAX_LABEL = 40
const MAX_VALUE = 20
const MAX_UNIT = 16
const STATUSES = ['ok', 'warn', 'alert'] as const
// The path of a dashboard route: the manifest schema's `route` pattern (a trailing slash and `/` alone are valid).
const DASHBOARD_PATH = /^\/([a-z0-9_-]+(\/[a-z0-9_-]+)*\/?)?$/
// A path inside the app, with an optional plain query; the segments are checked next.
const HREF = /^\/[A-Za-z0-9._~%/-]*(\?[A-Za-z0-9._~%&=+/-]*)?$/

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const safeHref = (href: string): boolean =>
  HREF.test(href) && !href.startsWith('//') && href.split('?')[0].split('/').slice(1).every((segment, index, all) => (segment === '' && index === all.length - 1) || !UNSAFE_SEGMENT.test(segment))

function parseCard(raw: unknown): ParsedCard | null {
  if (!isObject(raw)) return null
  const { label_vi: label, value, unit, status, href } = raw
  if (typeof label !== 'string' || label.trim().length < 1 || label.trim().length > MAX_LABEL) return null
  const text = typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('vi-VN', { maximumFractionDigits: 2 }) : typeof value === 'string' ? value : null
  if (text === null || text.length < 1 || text.length > MAX_VALUE) return null
  if (unit != null && (typeof unit !== 'string' || unit.length > MAX_UNIT)) return null
  if (href != null && (typeof href !== 'string' || !safeHref(href))) return null
  return {
    label: label.trim(),
    value: text,
    ...(unit ? { unit } : {}),
    status: STATUSES.find(name => name === status) ?? 'ok',
    ...(href ? { href } : {}),
  }
}

/** The valid cards of a dashboard answer, at most 12; a card that breaks the contract is dropped alone. Throws when the body is not `{ cards: [...] }`. */
export function parseCards(raw: unknown): ParsedCard[] {
  if (!isObject(raw) || !Array.isArray(raw.cards)) throw new Error('dashboard answer has no cards list')
  return raw.cards.slice(0, MAX_CARDS).flatMap(item => parseCard(item) ?? [])
}

/** Reads dashboards through the same gateway call as the feed: 1.5 s, 64 KB, 15 s cache, a failure remembered 5 s. */
export function createCardFetcher(deps: GatewayDeps): CardFetcher {
  const read = createGatewayReader(deps, { parse: parseCards, empty: () => [], failureLabel: 'Mini-app dashboard cards unavailable' })
  return async (app, path, role, htxCode) => {
    const framed = app.menu.some(entry => entry.roles.includes(role))
    return (await read(app.id, path, role, htxCode)).map(({ href, ...card }) => ({
      ...card,
      appId: app.id,
      appName: app.name,
      // The shell frames an app only for a role with a menu entry; without one the card is shown without a link.
      ...(href && framed ? { href: `/${role}/apps/${app.id}${href}` } : {}),
    }))
  }
}

/** The dashboard paths an app declares for a role; the manifest as stored is checked again here. */
function dashboardPaths(app: InstalledApp, role: AppRole): string[] {
  if (!Array.isArray(app.dashboards)) return []
  return app.dashboards.flatMap((item: unknown) => {
    if (!isObject(item) || !Array.isArray(item.roles) || !item.roles.includes(role)) return []
    if (typeof item.path === 'string' && DASHBOARD_PATH.test(item.path)) return [item.path]
    logger.error('Mini-app dashboard skipped: bad path', { appId: app.id, path: item.path })
    return []
  })
}

/**
 * The cards of the apps enabled for the cooperative that declare a dashboard for the role, in the order of the apps.
 * Apps are called together, so slow ones cost the timeout once; a failing app only loses its own cards, and any error here is no card.
 */
export async function loadAppCards(
  repository: { list: (htxCode: string | null) => Promise<InstalledApp[]> },
  role: AppRole,
  htxCode: string,
  fetchCards: CardFetcher,
  labs: boolean = isLabsEnabled(),
): Promise<AppCard[]> {
  if (!htxCode) return []
  try {
    const apps = (await repository.list(htxCode)).filter(app => labs || !isMergedIntoCore(app.id))
    const groups = await Promise.all(
      apps.flatMap(app =>
        dashboardPaths(app, role).map(async path => {
          try {
            return await fetchCards(app, path, role, htxCode)
          } catch (cause) {
            logger.error('Mini-app dashboard cards unavailable', { appId: app.id, cause })
            return []
          }
        }),
      ),
    )
    return groups.flat()
  } catch (cause) {
    logger.error('Mini-app dashboards unavailable', { role, cause })
    return []
  }
}

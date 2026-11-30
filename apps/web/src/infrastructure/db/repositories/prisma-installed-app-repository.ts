// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { InstalledApp } from '@/domain/entities/installed-app'
import { prisma } from '@/infrastructure/db/prisma.client'

type InstalledAppRow = Omit<InstalledApp, 'publicPrefixes'> & { public_prefixes: string[] }

const toInstalledApp = ({ public_prefixes, ...app }: InstalledAppRow): InstalledApp => ({ ...app, publicPrefixes: public_prefixes })

/**
 * Platform data that belongs to no HTX, read with Prisma because anonymous public requests carry no token (ruling R1).
 * Never cached: an app removed while its page is open must answer 404 on the next request.
 */
export class PrismaInstalledAppRepository {
  async find(id: string): Promise<InstalledApp | null> {
    const rows = await prisma.$queryRaw<InstalledAppRow[]>`
      SELECT id, name, version, menu, COALESCE(manifest #> '{routes,public}', '[]'::jsonb) AS public_prefixes,
             manifest ->> 'feed' AS feed, manifest -> 'dashboards' AS dashboards
      FROM platform.installed_apps WHERE id = ${id}`
    return rows[0] ? toInstalledApp(rows[0]) : null
  }

  /** The full manifest as installed, for the checks of what an app declared (services, telemetry). */
  async findManifest(id: string): Promise<Record<string, unknown> | null> {
    const rows = await prisma.$queryRaw<{ manifest: Record<string, unknown> }[]>`
      SELECT manifest FROM platform.installed_apps WHERE id = ${id}`
    return rows[0]?.manifest ?? null
  }

  /**
   * Installed apps enabled for `htxCode` or for every HTX (`*`); with null, only the latter. An app whose manifest
   * declares a `pack` is listed only when the cooperative has that pack in `htx_profiles.enabled_packs` (an unknown
   * cooperative has none). Menus, dashboard cards, the app store's created apps and the proxy all read this.
   */
  async list(htxCode: string | null): Promise<InstalledApp[]> {
    // One bound value, read through `me`, so the enablement and the pack check cannot disagree about the cooperative.
    const rows = await prisma.$queryRaw<InstalledAppRow[]>`
      WITH me AS (SELECT ${htxCode}::text AS code)
      SELECT a.id, a.name, a.version, a.menu, COALESCE(a.manifest #> '{routes,public}', '[]'::jsonb) AS public_prefixes,
             a.manifest ->> 'feed' AS feed, a.manifest -> 'dashboards' AS dashboards
      FROM me CROSS JOIN platform.installed_apps a
      WHERE EXISTS (
        SELECT 1 FROM platform.app_enablements e
        WHERE e.app_id = a.id AND (e.htx_code = me.code OR e.htx_code = '*'))
        AND (a.manifest ->> 'pack' IS NULL OR EXISTS (
          SELECT 1 FROM htx_profiles p WHERE p.htx_code = me.code AND a.manifest ->> 'pack' = ANY(p.enabled_packs)))
      ORDER BY a.id`
    return rows.map(toInstalledApp)
  }

  /** Same rule as `list`: enabled for the cooperative or for `*`, and its pack, if the app has one, is the cooperative's. */
  async isEnabledFor(appId: string, htxCode: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ enabled: boolean }[]>`
      WITH app AS (SELECT ${appId}::text AS id), me AS (SELECT ${htxCode}::text AS code)
      SELECT EXISTS (
        SELECT 1 FROM app CROSS JOIN me CROSS JOIN platform.app_enablements e JOIN platform.installed_apps a ON a.id = e.app_id
        WHERE e.app_id = app.id AND e.htx_code IN (me.code, '*')
          AND (a.manifest ->> 'pack' IS NULL OR EXISTS (
            SELECT 1 FROM htx_profiles p WHERE p.htx_code = me.code AND a.manifest ->> 'pack' = ANY(p.enabled_packs)))) AS enabled`
    return rows[0]?.enabled === true
  }
}

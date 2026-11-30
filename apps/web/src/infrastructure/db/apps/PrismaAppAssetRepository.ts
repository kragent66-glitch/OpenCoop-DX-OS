// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ConflictError, ForbiddenError } from '@/domain/errors'
import type {
  AppAsset, AppAssetContext, AppAssetEntity, AppAssetInput, AppAssetKind, AppAssetRepository, AppReading, AppReadingQuery,
} from '@/domain/apps/ports/AppAssetRepository'
import { prisma } from '@/infrastructure/db/prisma.client'

type Attributes = Record<string, unknown>

/**
 * Raw SQL on schema telemetry. Every statement is filtered by the context's htx (tenant_code / htx_code) and by the kinds
 * the calling app owns, so a bug in a route cannot reach another cooperative's rows or another app's kinds.
 * Nothing here deletes: deactivate sets active = false and keeps the asset and its readings.
 */
export class PrismaAppAssetRepository implements AppAssetRepository {
  /** Active kinds only: a kind an upgrade dropped is not the app's for the API any more (403 KIND_NOT_OWNED). */
  async findOwnedKind(appId: string, kind: string): Promise<AppAssetKind | null> {
    const rows = await prisma.$queryRaw<{ kind: string; ngsi_type: string | null; sensors: AppAssetKind['sensors'] }[]>`
      SELECT kind, ngsi_type, sensors FROM telemetry.asset_kinds WHERE kind = ${kind} AND owner_app = ${appId} AND active`
    return rows[0] ? { kind: rows[0].kind, ngsiType: rows[0].ngsi_type, sensors: rows[0].sensors } : null
  }

  async upsert(ctx: AppAssetContext, input: AppAssetInput, maxActive: number): Promise<{ created: boolean }> {
    return prisma.$transaction(async (tx) => {
      // One writer per app and cooperative, so the count below cannot be passed by two parallel calls.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.appId + '/' + ctx.htxCode}, 0))`
      const [state] = await tx.$queryRaw<{ active_count: number; is_active: boolean | null }[]>`
        SELECT
          (SELECT count(*)::int FROM telemetry.assets a JOIN telemetry.asset_kinds k ON k.kind = a.asset_kind
            WHERE a.tenant_code = ${ctx.htxCode} AND k.owner_app = ${ctx.appId} AND a.active) AS active_count,
          (SELECT a.active FROM telemetry.assets a
            WHERE a.tenant_code = ${ctx.htxCode} AND a.asset_kind = ${input.kind} AND a.asset_code = ${input.code}) AS is_active`
      if (state.is_active !== true && state.active_count >= maxActive) {
        throw new ConflictError('ASSET_LIMIT', `Tối đa ${maxActive} thực thể đang hoạt động cho mỗi app trong một HTX`)
      }
      const [row] = await tx.$queryRaw<{ created: boolean }[]>`
        INSERT INTO telemetry.assets (tenant_code, asset_kind, asset_code, owner_app, name, attributes)
        SELECT ${ctx.htxCode}, k.kind, ${input.code}, ${ctx.appId}, ${input.name}, ${JSON.stringify(input.attributes)}::jsonb
        FROM telemetry.asset_kinds k WHERE k.kind = ${input.kind} AND k.owner_app = ${ctx.appId}
        ON CONFLICT (tenant_code, asset_kind, asset_code) DO UPDATE
          SET name = EXCLUDED.name, attributes = EXCLUDED.attributes, owner_app = EXCLUDED.owner_app,
              active = true, deactivated_at = NULL
        RETURNING (xmax = 0) AS created`
      if (!row) throw new ForbiddenError('The kind does not belong to this app', 'KIND_NOT_OWNED')
      return { created: row.created }
    })
  }

  async list(ctx: AppAssetContext, kind?: string): Promise<AppAsset[]> {
    const rows = await prisma.$queryRaw<
      { asset_kind: string; asset_code: string; name: string | null; attributes: Attributes; active: boolean; registered_at: Date }[]
    >`
      SELECT a.asset_kind, a.asset_code, a.name, a.attributes, a.active, a.registered_at
      FROM telemetry.assets a JOIN telemetry.asset_kinds k ON k.kind = a.asset_kind
      WHERE a.tenant_code = ${ctx.htxCode} AND k.owner_app = ${ctx.appId} AND (${kind ?? null}::text IS NULL OR a.asset_kind = ${kind ?? null})
      ORDER BY a.asset_kind, a.asset_code`
    return rows.map((r) => ({
      kind: r.asset_kind, code: r.asset_code, name: r.name, attributes: r.attributes, active: r.active, registeredAt: r.registered_at,
    }))
  }

  async deactivate(ctx: AppAssetContext, kind: string, code: string): Promise<boolean> {
    const changed = await prisma.$executeRaw`
      UPDATE telemetry.assets a
      SET active = false, deactivated_at = CASE WHEN a.active THEN now() ELSE a.deactivated_at END
      WHERE a.tenant_code = ${ctx.htxCode} AND a.asset_kind = ${kind} AND a.asset_code = ${code}
        AND EXISTS (SELECT 1 FROM telemetry.asset_kinds k WHERE k.kind = a.asset_kind AND k.owner_app = ${ctx.appId})`
    return changed > 0
  }

  async readings(ctx: AppAssetContext, q: AppReadingQuery): Promise<AppReading[]> {
    return prisma.$queryRaw<AppReading[]>`
      SELECT r.sensor, r.ts, r.value
      FROM telemetry.asset_readings r
      WHERE r.htx_code = ${ctx.htxCode} AND r.asset_kind = ${q.kind} AND r.asset_code = ${q.code}
        AND EXISTS (SELECT 1 FROM telemetry.asset_kinds k WHERE k.kind = r.asset_kind AND k.owner_app = ${ctx.appId})
        AND (${q.sensor ?? null}::text IS NULL OR r.sensor = ${q.sensor ?? null})
        AND (${q.from ?? null}::timestamptz IS NULL OR r.ts >= ${q.from ?? null}::timestamptz)
        AND (${q.to ?? null}::timestamptz IS NULL OR r.ts <= ${q.to ?? null}::timestamptz)
      ORDER BY r.ts DESC
      LIMIT ${q.limit}`
  }

  async entities(ctx: AppAssetContext): Promise<AppAssetEntity[]> {
    const assets = await prisma.$queryRaw<
      { asset_kind: string; asset_code: string; name: string | null; attributes: Attributes; ngsi_type: string | null; sensors: { name: string }[] }[]
    >`
      SELECT a.asset_kind, a.asset_code, a.name, a.attributes, k.ngsi_type, k.sensors
      FROM telemetry.assets a JOIN telemetry.asset_kinds k ON k.kind = a.asset_kind
      WHERE a.tenant_code = ${ctx.htxCode} AND k.owner_app = ${ctx.appId} AND a.active AND k.active
      ORDER BY a.asset_kind, a.asset_code
      LIMIT 1000`
    const latest = await prisma.$queryRaw<{ asset_kind: string; asset_code: string; sensor: string; ts: Date; value: number }[]>`
      SELECT a.asset_kind, a.asset_code, r.sensor, r.ts, r.value
      FROM telemetry.assets a
      JOIN telemetry.asset_kinds k ON k.kind = a.asset_kind
      CROSS JOIN LATERAL jsonb_array_elements(k.sensors) AS s(spec)
      CROSS JOIN LATERAL (
        SELECT x.sensor, x.ts, x.value FROM telemetry.asset_readings x
        WHERE x.htx_code = a.tenant_code AND x.asset_kind = a.asset_kind AND x.asset_code = a.asset_code AND x.sensor = s.spec->>'name'
        ORDER BY x.ts DESC LIMIT 1) r
      WHERE a.tenant_code = ${ctx.htxCode} AND k.owner_app = ${ctx.appId} AND a.active AND k.active`
    const byAsset = new Map<string, AppReading[]>()
    for (const row of latest) {
      const key = `${row.asset_kind}/${row.asset_code}`
      byAsset.set(key, [...(byAsset.get(key) ?? []), { sensor: row.sensor, ts: row.ts, value: row.value }])
    }
    return assets.map((a) => ({
      kind: a.asset_kind, code: a.asset_code, name: a.name, attributes: a.attributes, ngsiType: a.ngsi_type,
      latest: byAsset.get(`${a.asset_kind}/${a.asset_code}`) ?? [],
    }))
  }
}

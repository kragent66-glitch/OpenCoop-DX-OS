// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ValidationError } from '@/domain/errors'
import { MAX_READINGS } from '@/domain/apps/ports/AppAssetRepository'
import { PrismaAppAssetRepository } from '@/infrastructure/db/apps/PrismaAppAssetRepository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { requireOwnedKind } from '@/lib/api/app-assets'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const assets = new PrismaAppAssetRepository()

function dateParam(params: URLSearchParams, name: string): Date | undefined {
  const raw = params.get(name)
  if (raw === null) return undefined
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) throw new ValidationError(`Invalid field '${name}'`)
  return date
}

async function listReadings(request: Request, context: { params: Promise<{ appId: string; kind: string; code: string }> }) {
  const { appId, kind, code } = await context.params
  const caller = await requireAppCaller(request, appId, 'telemetry')
  const declared = await requireOwnedKind(assets, appId, kind, code)
  const params = new URL(request.url).searchParams
  const sensor = params.get('sensor') ?? undefined
  if (sensor !== undefined && !declared.sensors.some((s) => s.name === sensor)) throw new ValidationError("Invalid field 'sensor'")
  const rawLimit = params.get('limit')
  const limit = rawLimit === null ? MAX_READINGS : Number(rawLimit)
  if (!Number.isInteger(limit) || limit < 1) throw new ValidationError("Invalid field 'limit'")
  const rows = await assets.readings(caller, {
    kind, code, sensor, from: dateParam(params, 'from'), to: dateParam(params, 'to'), limit: Math.min(limit, MAX_READINGS),
  })
  return NextResponse.json({ readings: rows.map((r) => ({ sensor: r.sensor, ts: r.ts.toISOString(), value: r.value })) })
}

export const GET = withErrorHandler(listReadings)

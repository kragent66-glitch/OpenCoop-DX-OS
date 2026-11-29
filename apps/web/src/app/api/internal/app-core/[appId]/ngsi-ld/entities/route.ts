// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ValidationError } from '@/domain/errors'
import { NGSI_TYPE_RE } from '@/domain/apps/ports/AppAssetRepository'
import { ngsiTypeOf, toNgsiEntity } from '@/domain/standards/ngsi-app-assets'
import { PrismaAppAssetRepository } from '@/infrastructure/db/apps/PrismaAppAssetRepository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const assets = new PrismaAppAssetRepository()

async function listEntities(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'telemetry')
  const type = new URL(request.url).searchParams.get('type') ?? undefined
  if (type !== undefined && !NGSI_TYPE_RE.test(type)) throw new ValidationError("Invalid field 'type'")
  const rows = await assets.entities(caller)
  return NextResponse.json(rows.filter((r) => type === undefined || ngsiTypeOf(r) === type).map((r) => toNgsiEntity(caller.htxCode, r)))
}

export const GET = withErrorHandler(listEntities)

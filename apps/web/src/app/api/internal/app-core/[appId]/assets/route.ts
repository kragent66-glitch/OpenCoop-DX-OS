// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { ValidationError } from '@/domain/errors'
import { KIND_RE } from '@/domain/apps/ports/AppAssetRepository'
import { PrismaAppAssetRepository } from '@/infrastructure/db/apps/PrismaAppAssetRepository'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const assets = new PrismaAppAssetRepository()

async function listAssets(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'telemetry')
  const kind = new URL(request.url).searchParams.get('kind') ?? undefined
  if (kind !== undefined && !KIND_RE.test(kind)) throw new ValidationError("Invalid field 'kind'")
  const rows = await assets.list(caller, kind)
  return NextResponse.json({
    assets: rows.map((a) => ({
      kind: a.kind, code: a.code, name_vi: a.name, attributes: a.attributes, active: a.active, registered_at: a.registeredAt.toISOString(),
    })),
  })
}

export const GET = withErrorHandler(listAssets)

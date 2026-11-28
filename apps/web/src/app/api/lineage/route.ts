// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { LineageRecallUseCase } from '@/application/lineage/LineageRecallUseCase'
import { PrismaLineageRepository } from '@/infrastructure/db/lineage/PrismaLineageRepository'
import { PrismaLotTraceRepository } from '@/infrastructure/db/repositories/prisma-lot-trace-repository'

export const dynamic = 'force-dynamic'

const querySchema = z.object({ kind: z.enum(['parcel', 'pesticide', 'batch', 'lot']), code: z.string().trim().min(1).max(120) })

// Recall drill: a read-only dry run. It never writes and needs no audit row.
async function getLineage(request: Request) {
  const tenant = await requireTenant()
  if (!['manager', 'officer', 'accountant'].includes(tenant.role)) {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }
  const url = new URL(request.url)
  const parsed = querySchema.safeParse({ kind: url.searchParams.get('kind'), code: url.searchParams.get('code') })
  if (!parsed.success) {
    return NextResponse.json({ error: { code: 'VALIDATION_ERROR', message: 'Chọn loại và nhập mã cần truy vết.' } }, { status: 400 })
  }
  const data = await new LineageRecallUseCase(new PrismaLineageRepository(), new PrismaLotTraceRepository()).drill(tenant, parsed.data)
  return NextResponse.json({ data })
}

export const GET = withErrorHandler(getLineage)

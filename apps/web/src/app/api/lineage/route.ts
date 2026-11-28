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

// direction defaults to the forward recall drill; backward traces one lot to its parcels and journal.
const querySchema = z.object({
  kind: z.enum(['parcel', 'pesticide', 'batch', 'lot']),
  code: z.string().trim().min(1).max(120),
  direction: z.enum(['forward', 'backward']).default('forward'),
}).refine(q => q.direction === 'forward' || q.kind === 'lot')

// Recall drill: a read-only dry run. It never writes and needs no audit row.
async function getLineage(request: Request) {
  const tenant = await requireTenant()
  if (!['manager', 'officer', 'accountant'].includes(tenant.role)) {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }
  const url = new URL(request.url)
  const parsed = querySchema.safeParse({ kind: url.searchParams.get('kind'), code: url.searchParams.get('code'), direction: url.searchParams.get('direction') ?? undefined })
  if (!parsed.success) {
    return NextResponse.json({ error: { code: 'VALIDATION_ERROR', message: 'Chọn loại và nhập mã cần truy vết.' } }, { status: 400 })
  }
  const useCase = new LineageRecallUseCase(new PrismaLineageRepository(), new PrismaLotTraceRepository())
  const { direction, ...root } = parsed.data
  const data = direction === 'backward' ? await useCase.backward(tenant, root.code) : await useCase.drill(tenant, root)
  return NextResponse.json({ data })
}

export const GET = withErrorHandler(getLineage)

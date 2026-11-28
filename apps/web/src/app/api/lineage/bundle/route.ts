// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { LineageRecallUseCase } from '@/application/lineage/LineageRecallUseCase'
import { PrismaLineageRepository } from '@/infrastructure/db/lineage/PrismaLineageRepository'
import { PrismaLotTraceRepository } from '@/infrastructure/db/repositories/prisma-lot-trace-repository'
import { EvidenceKeyNotConfiguredError } from '@/infrastructure/crypto/evidence-bundle-signer'

export const dynamic = 'force-dynamic'

async function getBundle(request: Request) {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager' && tenant.role !== 'officer') {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }
  const lot = new URL(request.url).searchParams.get('lot')?.trim()
  if (!lot) return NextResponse.json({ error: { code: 'VALIDATION_ERROR', message: 'Thiếu mã lô.' } }, { status: 400 })
  try {
    const bundle = await new LineageRecallUseCase(new PrismaLineageRepository(), new PrismaLotTraceRepository()).bundle(tenant, lot)
    return new NextResponse(JSON.stringify(bundle, null, 2), {
      headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="evidence-${bundle.lot_code}.json"`, 'Cache-Control': 'no-store' },
    })
  } catch (err) {
    if (err instanceof EvidenceKeyNotConfiguredError) {
      return NextResponse.json({ error: { code: 'EVIDENCE_KEY_MISSING', message: err.message } }, { status: 503 })
    }
    throw err
  }
}

export const GET = withErrorHandler(getBundle)

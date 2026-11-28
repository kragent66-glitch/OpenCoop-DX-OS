// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { requireRole } from '@/lib/api/route-helpers'
import { prisma } from '@/infrastructure/db/prisma.client'
import { toNgsiLdEntities } from '@/domain/standards/epcis-ngsi'

export const dynamic = 'force-dynamic'

const TYPES = ['AgriParcel', 'TeaProcessingBatch']

/** ETSI NGSI-LD entities of the caller's cooperative, read only. Codes, areas, quantities and states; no people. */
async function listEntities(request: Request) {
  const tenant = await requireTenant()
  requireRole(tenant, 'manager', 'officer')
  const type = new URL(request.url).searchParams.get('type')
  if (type !== null && !TYPES.includes(type)) {
    return NextResponse.json({ error: { code: 'VALIDATION', message: `type phải là một trong: ${TYPES.join(', ')}` } }, { status: 400 })
  }
  const [parcels, batches] = await Promise.all([
    type === null || type === 'AgriParcel'
      ? prisma.parcel.findMany({
          where: { household: { htx_profile_id: tenant.htxProfileId } },
          select: { parcel_code: true, area_ha: true, crop_type: true, status: true },
          orderBy: { parcel_code: 'asc' },
        })
      : [],
    type === null || type === 'TeaProcessingBatch'
      ? prisma.processingBatch.findMany({
          where: { htx_profile_id: tenant.htxProfileId },
          select: { batch_code: true, processed_on: true, status: true, fresh_kg: true, dry_kg: true, recovery_ratio: true },
          orderBy: { batch_code: 'asc' },
        })
      : [],
  ])
  const entities = toNgsiLdEntities(
    tenant.htxCode,
    parcels,
    batches.map(b => ({ ...b, fresh_kg: b.fresh_kg?.toNumber() ?? null, dry_kg: b.dry_kg?.toNumber() ?? null, recovery_ratio: b.recovery_ratio?.toNumber() ?? null })),
  )
  return new NextResponse(JSON.stringify(entities), { status: 200, headers: { 'Content-Type': 'application/ld+json' } })
}

export const GET = withErrorHandler(listEntities)

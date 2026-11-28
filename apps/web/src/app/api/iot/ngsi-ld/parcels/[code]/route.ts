// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { requireRole } from '@/lib/api/route-helpers'
import { prisma } from '@/infrastructure/db/prisma.client'
import { logger } from '@/lib/logger'
import { toNgsiLdParcelTwin, type NgsiReading } from '@/domain/standards/epcis-ngsi'

export const dynamic = 'force-dynamic'

/** Latest value of each sensor of one parcel; telemetry lives outside Prisma, so a missing table gives no readings. */
async function latestReadings(htxCode: string, parcelCode: string): Promise<NgsiReading[]> {
  try {
    return await prisma.$queryRaw<NgsiReading[]>`
      SELECT DISTINCT ON (sensor) sensor, value, ts FROM telemetry.sensor_readings
      WHERE htx_code = ${htxCode} AND parcel_code = ${parcelCode} ORDER BY sensor, ts DESC`
  } catch (err) {
    logger.error('Parcel readings unavailable', { htx_code: htxCode, err })
    return []
  }
}

/** ETSI NGSI-LD digital twin of one parcel of the caller's cooperative, read only. Codes, area, cycle and sensors; no people. */
async function getParcelTwin(_request: Request, context: { params: Promise<{ code: string }> }) {
  const tenant = await requireTenant()
  requireRole(tenant, 'manager', 'officer')
  const { code } = await context.params
  const parcel = await prisma.parcel.findFirst({
    where: { parcel_code: code, household: { htx_profile_id: tenant.htxProfileId } },
    select: {
      parcel_code: true, area_ha: true, crop_type: true, status: true, centroid_lat: true, centroid_lng: true,
      crop_cycles: { orderBy: { created_at: 'desc' }, take: 1, select: { season: true, sowed_at: true, harvested_at: true, estimated_harvest_date: true } },
    },
  })
  if (!parcel) return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy thửa này trong HTX.' } }, { status: 404 })
  const twin = toNgsiLdParcelTwin(tenant.htxCode, parcel, await latestReadings(tenant.htxCode, parcel.parcel_code))
  return new NextResponse(JSON.stringify(twin), { status: 200, headers: { 'Content-Type': 'application/ld+json' } })
}

export const GET = withErrorHandler(getParcelTwin)

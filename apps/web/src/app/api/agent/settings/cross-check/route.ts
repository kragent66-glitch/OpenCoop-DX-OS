// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { CrossCheckSettingsUseCase, crossCheckPreviewSchema, crossCheckThresholdsSchema } from '@/application/agent/cross-check-settings'
import { ForbiddenError } from '@/domain/errors'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** Managers and officers read the cross-check thresholds; only the manager changes them. */
async function getCrossCheckSettings(request: Request) {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager' && tenant.role !== 'officer') throw new ForbiddenError('Forbidden')
  const useCase = new CrossCheckSettingsUseCase()
  const thresholds = await useCase.read(tenant.htxCode)
  const params = Object.fromEntries(new URL(request.url).searchParams)
  const wantsPreview = Object.keys(params).some((key) => key.startsWith('preview_'))
  const wind_tunnel_30d = wantsPreview
    ? await useCase.windTunnel(tenant.htxCode, tenant.htxProfileId, new Date(), crossCheckPreviewSchema.parse(params))
    : undefined
  return NextResponse.json({ data: { thresholds, can_edit: tenant.role === 'manager', ...(wind_tunnel_30d && { wind_tunnel_30d }) } })
}

async function putCrossCheckSettings(request: Request) {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager') throw new ForbiddenError('Forbidden')
  const change = crossCheckThresholdsSchema.parse(await request.json().catch(() => null))
  const thresholds = await new CrossCheckSettingsUseCase().save(tenant.htxCode, `user:${tenant.userId}`, change)
  return NextResponse.json({ data: { thresholds, can_edit: true } })
}

export const GET = withErrorHandler(getCrossCheckSettings)
export const PUT = withErrorHandler(putCrossCheckSettings)

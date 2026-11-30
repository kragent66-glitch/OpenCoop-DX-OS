// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client'
import { GatewayHtxProfileReader } from '@/infrastructure/core/gateway-htx-profile-reader'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { GatewayBulletinReader } from '@/infrastructure/core/gateway-bulletin-reader'
import { GetLatestBulletinUseCase } from '@/application/bulletin/GetLatestBulletinUseCase'
import { selectDiseaseModel } from '@/domain/disease/select-disease-model'
import { toEnglishCommodity } from '@/lib/translations'

async function getBulletin(request: Request) {
  const { role, htxCode } = await requireTenant()
  if (role !== 'manager' && role !== 'officer') {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }

  const client = new CoreGatewayClient(role)
  const url = new URL(request.url)
  let commodity = url.searchParams.get('commodity')

  if (!commodity) {
    // Default to HTX primary crop
    const htx = await new GatewayHtxProfileReader(client).getProfile(htxCode)
    const crop = htx?.crop_types?.[0]
    // Workflows store bulletins under English commodity names; any tea variety reads the Tea bulletin.
    commodity = !crop || selectDiseaseModel(crop) === 'tea' ? 'Tea' : toEnglishCommodity(crop)
  }

  const useCase = new GetLatestBulletinUseCase(new GatewayBulletinReader(client))
  
  const data = await useCase.execute(commodity, htxCode)
  
  return NextResponse.json({ data })
}

export const GET = withErrorHandler(getBulletin)

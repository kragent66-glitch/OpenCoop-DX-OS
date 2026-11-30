// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { zaloLinkService } from '@/application/zalo/zalo-services'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

async function getZaloLinkStatus() {
  const tenant = await requireTenant()
  return NextResponse.json({ data: await zaloLinkService().status(tenant.userId) })
}

export const GET = withErrorHandler(getZaloLinkStatus)

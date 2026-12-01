// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { zaloCredentials, zaloLinkService } from '@/application/zalo/zalo-services'
import { zaloInboundAvailable } from '@/application/zalo/inbound-availability'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

async function getZaloLinkStatus() {
  const tenant = await requireTenant()
  return NextResponse.json({ data: { ...(await zaloLinkService().status(tenant.userId)), available: await zaloInboundAvailable(zaloCredentials()) } })
}

export const GET = withErrorHandler(getZaloLinkStatus)

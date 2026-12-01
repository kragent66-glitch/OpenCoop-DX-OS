// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'
import { requireCareStaff } from '@/lib/api/care-staff'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const bodySchema = z.object({ enabled: z.boolean() })

/** The customer care switch (`agent_settings` row `customer_care`, off by default). Managers and officers read it; only the manager changes it. */
async function getCareSwitch() {
  const tenant = await requireCareStaff()
  const enabled = await new PostgresCareRequestRepository().isCareEnabled(tenant.htxCode)
  return NextResponse.json({ data: { enabled, can_edit: tenant.role === 'manager' } })
}

async function putCareSwitch(request: Request) {
  const tenant = await requireCareStaff()
  if (tenant.role !== 'manager') throw new ForbiddenError('Chỉ trưởng HTX được bật hoặc tắt tư vấn khách hàng.')
  const body = bodySchema.safeParse(await request.json().catch(() => null))
  if (!body.success) throw new ValidationError('enabled phải là true hoặc false.')
  await new PostgresCareRequestRepository().setCareEnabled(tenant.htxCode, body.data.enabled, `user:${tenant.userId}`)
  return NextResponse.json({ data: { enabled: body.data.enabled, can_edit: true } })
}

export const GET = withErrorHandler(getCareSwitch)
export const PUT = withErrorHandler(putCareSwitch)

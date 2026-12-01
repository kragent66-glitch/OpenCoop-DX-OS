// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { requireTenant, type Tenant } from '@/lib/api/tenant'

const sessionIdSchema = z.string().uuid()

/** The signed-in manager or officer; every other role is refused. The cooperative always comes from the token. */
export async function requireCareStaff(): Promise<Tenant & { role: 'manager' | 'officer' }> {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager' && tenant.role !== 'officer') throw new ForbiddenError('Forbidden')
  return tenant as Tenant & { role: 'manager' | 'officer' }
}

/** The `[id]` of a conversation route (the context's params may be a promise). */
export async function sessionIdOf(context: unknown): Promise<string> {
  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const parsed = sessionIdSchema.safeParse((await params).id)
  if (!parsed.success) throw new ValidationError('Mã phiên không hợp lệ')
  return parsed.data
}

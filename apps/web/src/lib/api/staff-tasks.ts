// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { z } from 'zod'
import { StaffAssigneeDirectory } from '@/application/agent/staff/StaffAssigneeDirectory'
import { StaffTaskService } from '@/application/agent/staff/StaffTaskService'
import { ValidationError } from '@/domain/errors'
import { PostgresStaffTaskRepository } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { PrismaStaffSyncRepository } from '@/infrastructure/db/agent/PrismaStaffSyncRepository'
import { KeycloakAdminAdapter } from '@/infrastructure/db/auth/keycloak-admin.adapter'

export function staffTaskService(): StaffTaskService {
  return new StaffTaskService(new PostgresStaffTaskRepository(), new StaffAssigneeDirectory(new KeycloakAdminAdapter(), new PrismaStaffSyncRepository()))
}

const taskIdSchema = z.string().uuid()

/** The `[id]` of a task route (the context's params may be a promise). */
export async function taskIdOf(context: unknown): Promise<string> {
  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const parsed = taskIdSchema.safeParse((await params).id)
  if (!parsed.success) throw new ValidationError('Mã việc không hợp lệ')
  return parsed.data
}

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { requireCareStaff } from '@/lib/api/care-staff'
import { staffTaskService } from '@/lib/api/staff-tasks'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** The valid targets of a reassign (managers only); 503 while Keycloak cannot be asked. */
async function listAssignees() {
  const viewer = await requireCareStaff()
  return NextResponse.json({ assignees: await staffTaskService().assignees(viewer) })
}

export const GET = withErrorHandler(listAssignees)

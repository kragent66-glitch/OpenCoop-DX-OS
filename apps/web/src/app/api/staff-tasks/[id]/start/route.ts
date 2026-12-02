// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { requireCareStaff } from '@/lib/api/care-staff'
import { staffTaskService, taskIdOf } from '@/lib/api/staff-tasks'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

async function post(_request: Request, context: unknown) {
  const viewer = await requireCareStaff()
  const task = await staffTaskService().act(viewer, await taskIdOf(context), 'start')
  return NextResponse.json({ task })
}

export const POST = withErrorHandler(post)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireCareStaff } from '@/lib/api/care-staff'
import { staffTaskService } from '@/lib/api/staff-tasks'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const querySchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  status: z
    .string()
    .default('open,in_progress')
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.enum(['open', 'in_progress', 'done'])).min(1)),
})

/** The viewer's tasks (`mine`) or the cooperative's (`all`, managers only), by due date, at most 200. */
async function listTasks(request: Request) {
  const viewer = await requireCareStaff()
  const params = Object.fromEntries(new URL(request.url).searchParams)
  const query = querySchema.parse({ scope: params.scope || undefined, status: params.status || undefined })
  const tasks = await staffTaskService().list(viewer, query.scope, query.status)
  return NextResponse.json({ tasks })
}

export const GET = withErrorHandler(listTasks)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireCareStaff } from '@/lib/api/care-staff'
import { staffTaskService, taskIdOf } from '@/lib/api/staff-tasks'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const bodySchema = z.object({ assignee_ref: z.string().min(1).max(200) })

async function post(request: Request, context: unknown) {
  const viewer = await requireCareStaff()
  const body = bodySchema.parse(await request.json().catch(() => null))
  const task = await staffTaskService().reassign(viewer, await taskIdOf(context), body.assignee_ref)
  return NextResponse.json({ task })
}

export const POST = withErrorHandler(post)

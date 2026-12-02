// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { isApproverRole } from '@/application/agent/action-catalog'
import { BatchDecideProposalsUseCase, MAX_BATCH_IDS } from '@/application/agent/BatchDecideProposalsUseCase'
import { touchManagerActivity } from '@/application/agent/autopilot/manager-activity'
import { decisionUseCase, notifyProposalDecided } from '@/application/telegram/telegram-services'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

const bodySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(MAX_BATCH_IDS).refine((ids) => new Set(ids).size === ids.length),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .refine((body) => body.decision === 'approve' || body.note !== undefined)

const SYNC_OUTCOMES = new Set(['executed', 'failed', 'rejected', 'stale', 'expired'])

async function postBatchDecision(request: Request) {
  const session = await auth()
  if (!session?.user) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  }
  const tenant = await requireTenant()
  if (!isApproverRole(tenant.role)) {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }
  await touchManagerActivity(tenant.htxCode, tenant.role)

  const body = bodySchema.parse(await request.json().catch(() => null))
  const results = await new BatchDecideProposalsUseCase((input) => decisionUseCase().execute(input), new PrismaProposalRepository()).execute({
    ...body,
    tenant,
    userName: session.user.name || session.user.email || tenant.userId,
  })

  for (const result of results) {
    if (SYNC_OUTCOMES.has(result.outcome)) await notifyProposalDecided(tenant.htxCode, result.id)
  }
  return NextResponse.json({ data: { results } })
}

export const POST = withErrorHandler(postBatchDecision)

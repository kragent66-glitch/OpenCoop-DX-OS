// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ensureAppActions, getAction, type ApproverRole } from '@/application/agent/action-catalog'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { PrismaAutopilotRepository } from '@/infrastructure/db/agent/PrismaAutopilotRepository'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** Chặn on the web: stops a proposal that is waiting for the autopilot's next tick. Any approver of the kind may do it. */
async function postBlockProposal(_request: Request, context: unknown) {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager' && tenant.role !== 'officer') throw new ForbiddenError('Forbidden')
  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const { id } = await params
  if (!z.string().uuid().safeParse(id).success) throw new ValidationError('Mã đề xuất không hợp lệ')

  const proposal = await new PrismaProposalRepository().findById(tenant.htxCode, id)
  if (proposal) {
    await ensureAppActions(proposal.kind)
    const definition = getAction(proposal.kind, tenant.htxCode)
    if (definition && !definition.approverRoles.includes(tenant.role as ApproverRole)) throw new ForbiddenError('Forbidden')
  }
  const outcome = await new PrismaAutopilotRepository().block(tenant.htxCode, id, tenant.userId)
  return NextResponse.json({ data: { outcome } })
}

export const POST = withErrorHandler(postBlockProposal)

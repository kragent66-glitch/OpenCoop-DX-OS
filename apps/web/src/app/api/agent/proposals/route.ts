// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { ensureAppActions, isApproverRole } from '@/application/agent/action-catalog'
import { ListProposalsUseCase } from '@/application/agent/ListProposalsUseCase'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { loadJournalSubjects } from '@/application/agent/journal-subjects'
import { proposalItem } from '@/application/agent/proposal-item'
import { touchManagerActivity } from '@/application/agent/autopilot/manager-activity'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

async function getAgentProposals(request: Request) {
  const session = await auth()
  if (!session?.user) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  }
  const tenant = await requireTenant()
  if (!isApproverRole(tenant.role)) {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }

  await touchManagerActivity(tenant.htxCode, tenant.role)

  const url = new URL(request.url)
  const view = url.searchParams.get('view') === 'history' ? 'history' : 'open'
  const kind = url.searchParams.get('kind') || undefined

  const proposals = await new ListProposalsUseCase(new PrismaProposalRepository()).execute(tenant.htxCode, {
    view,
    kind,
    role: tenant.role,
  })

  if (proposals.some((p) => p.kind.startsWith('app.'))) await ensureAppActions()
  const labels = await loadJournalSubjects(proposals, tenant.htxProfileId)

  const data = proposals.map((p) => proposalItem(p, tenant, labels))

  return NextResponse.json({ data })
}

export const GET = withErrorHandler(getAgentProposals)

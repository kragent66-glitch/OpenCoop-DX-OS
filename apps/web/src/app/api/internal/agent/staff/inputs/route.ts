// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { StaffInputsUseCase } from '@/application/agent/staff/StaffInputsUseCase'
import { StaffAssigneeDirectory } from '@/application/agent/staff/StaffAssigneeDirectory'
import { KeycloakAdminAdapter } from '@/infrastructure/db/auth/keycloak-admin.adapter'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { PostgresStaffTaskRepository } from '@/infrastructure/db/agent/PostgresStaffTaskRepository'
import { PrismaCampaignCandidateSource } from '@/infrastructure/db/agent/PrismaCampaignCandidateSource'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { PrismaStaffSyncRepository } from '@/infrastructure/db/agent/PrismaStaffSyncRepository'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

/** What A8 reads before it proposes staff tasks (contract C4). The cooperative comes from the agent token. */
async function getAgentStaffInputs(request: Request) {
  const caller = await requireAgentCaller(request)
  const source = new PrismaCampaignCandidateSource()
  const staff = new PrismaStaffSyncRepository()
  const inputs = await new StaffInputsUseCase(
    new PrismaProposalRepository(),
    staff,
    (htx, ids, codes) => source.parcelsByIdsOrCodes(htx, ids, codes),
    new PostgresChatSessionRepository(),
    new StaffAssigneeDirectory(new KeycloakAdminAdapter(), staff),
    new PostgresStaffTaskRepository()
  ).execute(caller.htxCode)
  return NextResponse.json({ data: inputs })
}

export const GET = withErrorHandler(getAgentStaffInputs)

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { requireRole } from '@/lib/api/route-helpers'
import { journalReviewVerdicts } from '@/application/agent/journal-review-verdicts'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'

/** The open A1 verdict of every journal entry the cooperative has, in one query. */
async function getJournalReviewStatus() {
  const tenant = await requireTenant()
  requireRole(tenant, 'officer', 'manager')
  const proposals = await new PrismaProposalRepository().list(tenant.htxCode, { statuses: ['proposed'], agent: 'journal-review', limit: 1000 })
  return NextResponse.json({ data: journalReviewVerdicts(proposals) })
}

export const GET = withErrorHandler(getJournalReviewStatus)

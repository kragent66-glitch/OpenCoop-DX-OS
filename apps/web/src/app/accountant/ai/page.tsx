// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { ProposalInbox } from '@/components/features/agent/ProposalInbox'
import { requireTenant } from '@/lib/api/tenant'

/** The accountant's inbox: only the money proposals the API lets this role decide, one by one. */
export default async function AccountantAiInboxPage({ searchParams }: { searchParams?: { proposal?: string } }) {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user?.role !== 'accountant') redirect('/unauthorized')

  await requireTenant()

  return <ProposalInbox role="accountant" focusId={typeof searchParams?.proposal === 'string' ? searchParams.proposal : undefined} />
}

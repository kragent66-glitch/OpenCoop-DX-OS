// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { redirect } from 'next/navigation'
import { MessageSquare } from 'lucide-react'
import { auth } from '@/auth'
import { PageHeader } from '@/components/ui/PageHeader'
import { ConversationDetailPanel } from '@/components/features/care/ConversationDetailPanel'
import { requireTenant } from '@/lib/api/tenant'

export default async function OfficerConversationPage({ params }: { params: { id: string } }) {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user?.role !== 'officer') redirect('/unauthorized')
  await requireTenant()

  return (
    <div>
      <PageHeader icon={<MessageSquare size={28} />} title="Hội thoại khách" description="Đọc hội thoại, tiếp nhận tư vấn hoặc trả lời khách khi AI cần người giúp." />
      <ConversationDetailPanel id={params.id} basePath="/officer" role="officer" />
    </div>
  )
}

// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { redirect } from 'next/navigation'
import { MessageSquare } from 'lucide-react'
import { auth } from '@/auth'
import { PageHeader } from '@/components/ui/PageHeader'
import { ConversationListPanel } from '@/components/features/care/ConversationListPanel'
import { requireTenant } from '@/lib/api/tenant'

export default async function OfficerConversationsPage() {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user?.role !== 'officer') redirect('/unauthorized')
  await requireTenant()

  return (
    <div>
      <PageHeader icon={<MessageSquare size={28} />} title="Hội thoại khách" description="Khách hỏi qua Telegram và Zalo. AI trả lời trước; cán bộ tiếp nhận khi cần." />
      <ConversationListPanel basePath="/officer" />
    </div>
  )
}

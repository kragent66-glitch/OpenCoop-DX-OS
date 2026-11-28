// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { ChatInterface } from '@/components/ui/chat-interface/chat-interface'

export const metadata = {
  title: 'Chatbot',
  description: 'Hỏi đáp số liệu vận hành của HTX với trợ lý AI',
}

export default async function AccountantChatPage() {
  const session = await auth()
  if (!session) redirect('/login')
  if (session.user.role !== 'accountant') redirect('/unauthorized')

  return <ChatInterface role="accountant" />
}

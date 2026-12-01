// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CHAT_ACTIONS } from '@/application/telegram/chat/actions'
import { CHAT_TOOLS } from '@/application/telegram/chat/tools'

// The sort of the chat tools and actions into tea work (tea-core pack) and core work (every cooperative), pinned by name.
describe('chat tools and actions by pack (spec §4.3)', () => {
  test('tea tools carry pack tea-core, the others carry none', () => {
    expect(CHAT_TOOLS.filter((t) => t.pack === 'tea-core').map((t) => t.name)).toEqual([
      'today', 'market', 'bulletin', 'journal', 'harvest_schedule', 'parcels', 'lots', 'nearby', 'certificate', 'soil', 'photo', 'diseases',
    ])
    expect(CHAT_TOOLS.filter((t) => t.pack === undefined).map((t) => t.name)).toEqual([
      'pending', 'weather', 'notifications', 'search', 'households', 'members', 'profile', 'documents', 'partners',
    ])
  })

  test('tea actions carry pack tea-core, the others carry none', () => {
    expect(CHAT_ACTIONS.filter((a) => a.pack === 'tea-core').map((a) => a.name).sort()).toEqual([
      'disease.report', 'disease.review', 'harvest.approve', 'harvest.schedule', 'journal.batch_approve', 'journal.create',
      'journal.delete', 'journal.edit', 'lot.create', 'lot.export_qr', 'parcel.delete', 'round.start',
    ])
    expect(CHAT_ACTIONS.filter((a) => a.pack === undefined).map((a) => a.name).sort()).toEqual([
      'household.add', 'household.edit', 'member.approve', 'member.remove', 'notification.announce', 'notification.clear', 'notification.read', 'profile.edit',
    ])
  })

  test('every tool and action is in exactly one of the two groups', () => {
    for (const entry of [...CHAT_TOOLS, ...CHAT_ACTIONS]) expect([undefined, 'tea-core']).toContain(entry.pack)
  })
})

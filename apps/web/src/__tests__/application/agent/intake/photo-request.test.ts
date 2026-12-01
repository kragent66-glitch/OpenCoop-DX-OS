/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { AssistantRequests } from '@/application/telegram/assistant/AssistantRequests'
import { AssistantResultUseCase } from '@/application/telegram/assistant/AssistantResult'
import type { ChatUser } from '@/application/telegram/chat/types'
import type { AssistantRequestRow, ExpiredAssistantRequest } from '@/domain/telegram/ports/AssistantRequestRepository'
import type { TelegramLink } from '@/domain/telegram/ports/TelegramRepository'

const NOW = new Date('2026-12-01T03:00:00Z')
const PHOTO = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
const FARMER: ChatUser = {
  tenant: { userId: 'u-farmer', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' },
  userName: 'Hoa', householdId: null, telegramUserId: '42', chatId: 42,
}
const link: TelegramLink = { id: 'l', kind: 'user', userId: 'u-farmer', userName: 'Hoa', role: 'farmer', htxCode: 'ST', telegramUserId: '42', chatId: '42', linkedAt: NOW }

function repo(rows: Partial<AssistantRequestRow>[] = []) {
  const map = new Map(rows.map((r) => [r.id!, { htxCode: 'ST', telegramUserId: '42', chatId: '42', userId: 'u-farmer', role: 'farmer', text: 'x', status: 'claimed', createdAt: NOW, runId: null, ...r } as AssistantRequestRow]))
  return {
    create: jest.fn(async () => 'new-id'),
    claim: jest.fn(async () => []),
    find: jest.fn(async (id: string) => map.get(id) ?? null),
    finish: jest.fn(async () => true),
    expireOlderThan: jest.fn(async () => [] as ExpiredAssistantRequest[]),
  }
}

describe('the photo of a request', () => {
  it('submit hands the photo key to the stored request', async () => {
    const requests = repo()
    const service = new AssistantRequests(requests, { heartbeatLastSeen: async () => NOW })
    expect(await service.submit(FARMER, 'cho ăn', NOW, 77, PHOTO)).toBe(true)
    expect(requests.create).toHaveBeenCalledWith(expect.objectContaining({ messageId: '77', photoKey: PHOTO }))
    await service.submit(FARMER, 'cho ăn', NOW, 78)
    expect(requests.create).toHaveBeenLastCalledWith(expect.not.objectContaining({ photoKey: expect.anything() }))
  })

  it('the result gives the engine the photo of the request as the fifth argument, and a request without one gets none (the sixth names the request)', async () => {
    const requests = repo([{ id: 'r1', messageId: '77', photoKey: PHOTO }, { id: 'r2', messageId: '78' }])
    const engine = { applyIntent: jest.fn(async () => []) }
    const useCase = new AssistantResultUseCase({
      requests: requests as never, links: { activeUserLinkByTelegramUser: jest.fn(async () => link) },
      users: { resolve: jest.fn(async () => FARMER) } as never, engine, enqueue: jest.fn(async () => undefined),
    })
    await useCase.execute('ST', 'r1', { type: 'unknown' }, null, NOW)
    expect(engine.applyIntent).toHaveBeenLastCalledWith(FARMER, { type: 'unknown' }, NOW, 'telegram:42:77', PHOTO, { requestId: 'r1', followUp: false })
    await useCase.execute('ST', 'r2', { type: 'unknown' }, null, NOW)
    expect(engine.applyIntent).toHaveBeenLastCalledWith(FARMER, { type: 'unknown' }, NOW, 'telegram:42:78', undefined, { requestId: 'r2', followUp: false })
  })

  it('the photo is deleted when the sender is no longer linked', async () => {
    const photos = { delete: jest.fn(async () => undefined) }
    const useCase = new AssistantResultUseCase({
      requests: repo([{ id: 'r1', photoKey: PHOTO }]) as never, links: { activeUserLinkByTelegramUser: jest.fn(async () => null) },
      users: { resolve: jest.fn() } as never, engine: { applyIntent: jest.fn() }, enqueue: jest.fn(async () => undefined), photos,
    })
    expect(await useCase.execute('ST', 'r1', { type: 'unknown' }, null, NOW)).toBe('ok')
    expect(photos.delete).toHaveBeenCalledWith(PHOTO)
  })

  it('the photos of requests that expired are deleted, and one that cannot be deleted does not stop the rest', async () => {
    const requests = repo()
    const expired = [{ htxCode: 'ST', chatId: '1', role: 'farmer' as const, photoKey: PHOTO }, { htxCode: 'ST', chatId: '2', role: 'farmer' as const }, { htxCode: 'ST', chatId: '3', role: 'farmer' as const, photoKey: 'intake/ST/b.png' }]
    requests.expireOlderThan.mockResolvedValueOnce(expired)
    const photos = { delete: jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined) }
    const service = new AssistantRequests(requests, { heartbeatLastSeen: async () => NOW }, photos)
    expect(await service.expire(NOW)).toEqual(expired)
    expect(photos.delete.mock.calls).toEqual([[PHOTO], ['intake/ST/b.png']])
  })
})

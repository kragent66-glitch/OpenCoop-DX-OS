// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { prisma } from '@/infrastructure/db/prisma.client'
import { PrismaHouseholdRepository } from '@/infrastructure/db/farm/PrismaHouseholdRepository'
import { ConflictError } from '@/domain/errors'

jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    household: { updateMany: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
  },
}))

const mock = (fn: unknown) => fn as jest.Mock
const row = (over: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Lò Văn A', phone: '0900000001', address: 'Xã A', keycloak_user_id: null, parcels: [], ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  mock(prisma.household.findUnique).mockResolvedValue(row())
  mock(prisma.household.update).mockResolvedValue(row())
})

describe('PrismaHouseholdRepository.update phone lock', () => {
  test('changes the phone of an unlinked household in one guarded statement', async () => {
    mock(prisma.household.updateMany).mockResolvedValue({ count: 1 })
    await new PrismaHouseholdRepository().update('h1', { phone: '0900000099' })
    expect(prisma.household.updateMany).toHaveBeenCalledWith({
      where: { id: 'h1', OR: [{ keycloak_user_id: null }, { phone: '0900000099' }] },
      data: expect.objectContaining({ phone: '0900000099' }),
    })
  })

  test('a linked household cannot take another phone: the guard matches no row and the answer is 409', async () => {
    mock(prisma.household.updateMany).mockResolvedValue({ count: 0 })
    const error = await new PrismaHouseholdRepository().update('h1', { phone: '0900000099' }).catch((e) => e)
    expect(error).toBeInstanceOf(ConflictError)
    expect(error.code).toBe('HOUSEHOLD_PHONE_LOCKED')
    expect(prisma.household.update).not.toHaveBeenCalled()
  })

  test('a linked household may keep its phone while the address changes', async () => {
    mock(prisma.household.updateMany).mockResolvedValue({ count: 1 })
    await new PrismaHouseholdRepository().update('h1', { phone: '0900000001', address: 'Xã mới' })
    expect(prisma.household.updateMany).toHaveBeenCalledWith({
      where: { id: 'h1', OR: [{ keycloak_user_id: null }, { phone: '0900000001' }] },
      data: expect.objectContaining({ phone: '0900000001', address: 'Xã mới' }),
    })
  })

  test('an update without a phone needs no phone guard', async () => {
    await new PrismaHouseholdRepository().update('h1', { owner_name: 'Lò Văn B' })
    expect(prisma.household.updateMany).not.toHaveBeenCalled()
    expect(prisma.household.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'h1' } }))
  })
})

describe('PrismaHouseholdRepository.update address', () => {
  test('a cleared address is stored as null, as create stores it', async () => {
    await new PrismaHouseholdRepository().update('h1', { owner_name: 'Lò Văn A', address: '' })
    expect(prisma.household.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ address: null }) }))
  })
})

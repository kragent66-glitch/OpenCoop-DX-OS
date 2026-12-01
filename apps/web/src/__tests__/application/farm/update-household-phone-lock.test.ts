// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { UpdateHouseholdUseCase } from '@/application/farm/UpdateHouseholdUseCase'
import type { HouseholdPort, HouseholdSummary } from '@/domain/farm/ports/HouseholdPort'
import { ConflictError } from '@/domain/errors'

const household = (over: Partial<HouseholdSummary> = {}): HouseholdSummary => ({
  id: 'h1',
  household_code: '0900000001',
  name: 'Lò Văn A',
  phone: '0900000001',
  address: 'Xã A',
  parcel_count: 0,
  total_area_ha: 0,
  keycloak_user_id: null,
  ...over,
})

function repoWith(existing: HouseholdSummary | null) {
  const update = jest.fn(async (_id: string, data: Partial<HouseholdSummary>) => ({ ...existing!, ...data }))
  const port = { findById: jest.fn(async () => existing), update } as unknown as HouseholdPort
  return { port, update }
}

const run = (port: HouseholdPort, data: { phone?: string; address?: string }) =>
  new UpdateHouseholdUseCase(port).execute('h1', data, 'MANAGER')

describe('UpdateHouseholdUseCase phone lock (HOUSEHOLD_PHONE_LOCKED)', () => {
  test('a linked household keeps its phone but may change the address', async () => {
    const { port, update } = repoWith(household({ keycloak_user_id: 'kc-1' }))
    await expect(run(port, { phone: '0900000001', address: 'Xã mới' })).resolves.toMatchObject({ address: 'Xã mới' })
    expect(update).toHaveBeenCalledWith('h1', { phone: '0900000001', address: 'Xã mới' })
  })

  test('a linked household refuses a new phone with 409 HOUSEHOLD_PHONE_LOCKED', async () => {
    const { port, update } = repoWith(household({ keycloak_user_id: 'kc-1' }))
    const error = await run(port, { phone: '0900000099' }).catch((e) => e)
    expect(error).toBeInstanceOf(ConflictError)
    expect(error.code).toBe('HOUSEHOLD_PHONE_LOCKED')
    expect(error.message).toBe('Hộ này đã nối tài khoản; số điện thoại là khoá nối nên không đổi được')
    expect(update).not.toHaveBeenCalled()
  })

  test('an unlinked household may change its phone', async () => {
    const { port, update } = repoWith(household({ keycloak_user_id: null }))
    await run(port, { phone: '0900000099' })
    expect(update).toHaveBeenCalledWith('h1', { phone: '0900000099' })
  })
})

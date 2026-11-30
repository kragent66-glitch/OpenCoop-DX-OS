/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaFreshLeafTicketRepository } from '@/infrastructure/db/weighing/PrismaFreshLeafTicketRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    freshLeafTicket: {
      create: jest.fn(async () => ({
        id: 'tk1', ticket_no: 'TC-PC-20261130-001', household_id: 'h1', parcel_id: 'p1', grade_id: 'g1', cycle_id: null,
        weighed_at: new Date('2026-11-30T01:00:00Z'), gross_kg: '10.0', deduction_pct: '0.0', net_kg: '10.0', price_vnd_per_kg: 1000,
        amount_vnd: BigInt(10000), status: 'VALID', void_reason: null, settlement_id: null,
        household: { name: 'Nguyen Van A', keycloak_user_id: 'u1' }, parcel: { parcel_code: 'P-1' }, grade: { name: 'A' },
      })),
    },
  }
  return { prisma: { tx, $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)) } }
})

const ticket = {
  htx_profile_id: 'htx-1', ticket_no: 'TC-PC-20261130-001', household_id: 'h1', parcel_id: 'p1', cycle_id: null, grade_id: 'g1',
  weighed_at: new Date('2026-11-30T01:00:00Z'), gross_kg: 10, deduction_pct: 0, net_kg: 10, price_vnd_per_kg: 1000,
  amount_vnd: BigInt(10000), created_by_id: 'u9', client_id: null,
}

it('emits tea.leaf_ticket.created in the transaction of the ticket, for its cooperative, with identifiers only', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaFreshLeafTicketRepository().inTicketTransaction((unit) => unit.insert(ticket as never))
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [usedTx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(usedTx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'tea.leaf_ticket.created',
    htxProfileId: 'htx-1',
    subject: 'tk1',
    payload: { ticket_id: 'tk1', household_id: 'h1', parcel_id: 'p1', grade_id: 'g1' },
  })
})

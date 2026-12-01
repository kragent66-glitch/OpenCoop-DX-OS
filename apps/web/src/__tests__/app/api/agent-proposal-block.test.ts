/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { POST as blockProposal } from '@/app/api/agent/proposals/[id]/block/route'
import { requireTenant } from '@/lib/api/tenant'

const block = jest.fn()
const findById = jest.fn()

jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/infrastructure/db/agent/PrismaAutopilotRepository', () => ({ PrismaAutopilotRepository: jest.fn(() => ({ block })) }))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({ PrismaProposalRepository: jest.fn(() => ({ findById })) }))

const ID = '00000000-0000-4000-8000-000000000001'
const manager = { userId: 'mgr-1', role: 'manager', htxCode: 'TC', htxProfileId: 'p' }
const call = (id = ID) => blockProposal(new Request(`http://web/api/agent/proposals/${id}/block`, { method: 'POST' }), { params: Promise.resolve({ id }) })

beforeEach(() => {
  jest.clearAllMocks()
  ;(requireTenant as jest.Mock).mockResolvedValue(manager)
  findById.mockResolvedValue({ id: ID, htxCode: 'TC', kind: 'notification.internal' })
})

describe('POST /api/agent/proposals/[id]/block', () => {
  test.each(['blocked', 'already_ran', 'not_scheduled', 'not_found'])('answers 200 with the outcome %s of the repository', async (outcome) => {
    block.mockResolvedValue(outcome)
    const res = await call()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { outcome } })
    expect(block).toHaveBeenCalledWith('TC', ID, 'mgr-1')
  })

  test('an officer may block a kind an officer approves', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValue({ ...manager, userId: 'off-1', role: 'officer' })
    block.mockResolvedValue('blocked')
    expect((await call()).status).toBe(200)
    expect(block).toHaveBeenCalledWith('TC', ID, 'off-1')
  })

  test('an officer cannot block a kind only a manager approves, and nothing is written', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValue({ ...manager, role: 'officer' })
    findById.mockResolvedValue({ id: ID, htxCode: 'TC', kind: 'notification.households' })
    expect((await call()).status).toBe(403)
    expect(block).not.toHaveBeenCalled()
  })

  test('a farmer is refused and nothing is read', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValue({ ...manager, role: 'farmer' })
    expect((await call()).status).toBe(403)
    expect(findById).not.toHaveBeenCalled()
    expect(block).not.toHaveBeenCalled()
  })

  test('a proposal of another cooperative reads as not_found', async () => {
    findById.mockResolvedValue(null)
    block.mockResolvedValue('not_found')
    const res = await call()
    expect(res.status).toBe(200)
    expect((await res.json()).data.outcome).toBe('not_found')
  })

  test('an id that is not a uuid answers 400', async () => {
    expect((await call('nope')).status).toBe(400)
    expect(block).not.toHaveBeenCalled()
  })
})

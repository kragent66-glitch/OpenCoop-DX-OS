/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as getEvents } from '@/app/api/internal/agent/events/route'
import { POST as postAck } from '@/app/api/internal/agent/events/ack/route'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { requireAgentCaller } from '@/lib/api/internal-agent-auth'

const readMock = jest.fn()
const ackMock = jest.fn()

jest.mock('@/lib/api/internal-agent-auth', () => ({ requireAgentCaller: jest.fn() }))
jest.mock('@/infrastructure/db/outbox/agent-events', () => ({
  readAgentEvents: (...args: unknown[]) => readMock(...args),
  ackAgentEvents: (...args: unknown[]) => ackMock(...args),
}))

const get = (query = '') => getEvents(new Request(`http://web/api/internal/agent/events${query}`), undefined)
const ack = (body: unknown) =>
  postAck(new Request('http://web/api/internal/agent/events/ack', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), undefined)

describe('Internal agent events routes', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(requireAgentCaller as jest.Mock).mockResolvedValue({ sub: 'sa-tc', azp: 'dxos-agent-tc', htxCode: 'TC', roles: ['agent'] })
  })

  test('GET returns the events of the cooperative of the token, whatever the query says', async () => {
    readMock.mockResolvedValueOnce({ events: [{ id: 5, occurred_at: '2026-12-01T00:00:00.000Z', topic: 'tea.leaf_ticket.created', subject: 't1', payload: {} }], cursor: 4 })
    const res = await get('?limit=20&htx_code=LB&htxCode=LB')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: { events: [{ id: 5, occurred_at: '2026-12-01T00:00:00.000Z', topic: 'tea.leaf_ticket.created', subject: 't1', payload: {} }], cursor: 4 },
    })
    expect(readMock).toHaveBeenCalledWith('TC', 20)
  })

  test('GET bounds limit to 1..100 (default 50) and rejects anything else with 400', async () => {
    readMock.mockResolvedValue({ events: [], cursor: 0 })
    expect((await get()).status).toBe(200)
    expect(readMock).toHaveBeenLastCalledWith('TC', 50)
    expect((await get('?limit=1')).status).toBe(200)
    expect((await get('?limit=100')).status).toBe(200)
    for (const bad of ['0', '101', '-1', 'abc', '1.5', '']) {
      expect((await get(`?limit=${bad}`)).status).toBe(400)
    }
    expect(readMock).toHaveBeenCalledTimes(3)
  })

  test('GET and POST refuse a caller that fails the gateway or token check, before touching the database', async () => {
    ;(requireAgentCaller as jest.Mock).mockRejectedValue(new ForbiddenError('INTERNAL_GATEWAY_REQUIRED'))
    expect((await get()).status).toBe(403)
    expect((await ack({ last_id: 1 })).status).toBe(403)
    expect(readMock).not.toHaveBeenCalled()
    expect(ackMock).not.toHaveBeenCalled()
  })

  test('POST ack moves the cursor of the cooperative of the token and returns it', async () => {
    ackMock.mockResolvedValueOnce(9)
    const res = await ack({ last_id: 9, htx_code: 'LB' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { cursor: 9 } })
    expect(ackMock).toHaveBeenCalledWith('TC', 9)
  })

  test('POST ack validates last_id and passes a refusal of the repository on as 400', async () => {
    for (const bad of [{}, { last_id: 0 }, { last_id: -3 }, { last_id: 1.5 }, { last_id: '7' }, { last_id: Number.MAX_SAFE_INTEGER + 2 }, 'not json']) {
      expect((await ack(bad)).status).toBe(400)
    }
    expect(ackMock).not.toHaveBeenCalled()
    ackMock.mockRejectedValueOnce(new ValidationError('INVALID_LAST_ID'))
    expect((await ack({ last_id: 999 })).status).toBe(400)
  })
})

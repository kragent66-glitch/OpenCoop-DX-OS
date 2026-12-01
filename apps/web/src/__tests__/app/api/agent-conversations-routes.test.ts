/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { GET as list } from '@/app/api/agent/conversations/route'
import { GET as detail } from '@/app/api/agent/conversations/[id]/route'
import { POST as takeover } from '@/app/api/agent/conversations/[id]/takeover/route'
import { POST as release } from '@/app/api/agent/conversations/[id]/release/route'
import { POST as close } from '@/app/api/agent/conversations/[id]/close/route'
import { POST as message } from '@/app/api/agent/conversations/[id]/messages/route'
import { GET as getCare, PUT as putCare } from '@/app/api/agent/settings/care/route'
import { ConflictError, NotFoundError } from '@/domain/errors'
import { requireTenant } from '@/lib/api/tenant'

const service = { list: jest.fn(), detail: jest.fn(), takeOver: jest.fn(), release: jest.fn(), close: jest.fn(), reply: jest.fn() }
const careRepo = { isCareEnabled: jest.fn(), setCareEnabled: jest.fn() }

jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/application/care/care-services', () => ({ conversationService: () => service }))
jest.mock('@/infrastructure/db/agent/PostgresCareRequestRepository', () => ({ PostgresCareRequestRepository: jest.fn(() => careRepo) }))

const ID = '3f2b1c2e-8a5d-4c1b-9d57-0c8e8b0a1f11'
const ctx = { params: Promise.resolve({ id: ID }) }
const req = (url: string, body?: unknown) => new Request(`http://web${url}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
const session = { id: ID, channel: 'telegram', workflowKind: 'sales', status: 'handed_off', assignedTo: 'u1', handedOffAt: null, lastMessageAt: new Date(), createdAt: new Date(), externalUserId: '555' }
const as = (role: string, htxCode = 'TC') => (requireTenant as jest.Mock).mockResolvedValue({ userId: 'u1', role, htxCode, htxProfileId: 'p1' })

describe('conversations API', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    as('manager')
  })

  test.each(['farmer', 'accountant'])('refuses the %s role on every route before touching the service', async (role) => {
    as(role)
    const calls = [list(req('/api/agent/conversations'), {}), detail(req('/x'), ctx), takeover(req('/x', {}), ctx), release(req('/x', {}), ctx), close(req('/x', {}), ctx), message(req('/x', { text: 'a' }), ctx), putCare(req('/x', { enabled: true }), {})]
    for (const res of await Promise.all(calls)) expect(res.status).toBe(403)
    expect(Object.values(service).every((f) => f.mock.calls.length === 0)).toBe(true)
  })

  test('list scopes by the caller cooperative, parses filters and hides the customer chat id', async () => {
    service.list.mockResolvedValue({ items: [{ ...session, lastMessage: { role: 'user', content: 'Giá chè?' } }], total: 1 })
    const res = await list(req('/api/agent/conversations?kind=sales&status=handed_off&page=2'), {})
    expect(service.list).toHaveBeenCalledWith('TC', { workflowKind: 'sales', status: 'handed_off' }, 2)
    const body = await res.json()
    expect(body.data).toMatchObject({ total: 1, page: 2, page_size: 20 })
    expect(body.data.items[0]).toMatchObject({ id: ID, kind: 'sales', assigned_to_me: true, last_message: { content: 'Giá chè?' } })
    expect(JSON.stringify(body)).not.toContain('555')
  })

  test('list refuses an unknown filter value', async () => {
    expect((await list(req('/api/agent/conversations?kind=intake'), {})).status).toBe(400)
    expect((await list(req('/api/agent/conversations?status=nope'), {})).status).toBe(400)
  })

  test('another cooperative session id is a 404 and the lookup used the caller cooperative', async () => {
    as('officer', 'ST')
    service.detail.mockRejectedValue(new NotFoundError('Không tìm thấy phiên tư vấn.'))
    expect((await detail(req('/x'), ctx)).status).toBe(404)
    expect(service.detail).toHaveBeenCalledWith('ST', ID)
  })

  test('a malformed id is 400', async () => {
    expect((await detail(req('/x'), { params: Promise.resolve({ id: 'nope' }) })).status).toBe(400)
  })

  test('detail returns messages, summary parts and quick replies', async () => {
    service.detail.mockResolvedValue({
      session,
      messages: [{ id: 1, role: 'assistant', content: 'Chào', intent: { intent: 'price', quick_replies: ['a'] }, createdAt: new Date() }],
      summaryParts: { chu_de: 'a', yeu_cau: 'b', trang_thai: 'c', viec_can_lam: 'd' },
      quickReplies: ['a'],
    })
    const body = await (await detail(req('/x'), ctx)).json()
    expect(body.data.summary_parts.chu_de).toBe('a')
    expect(body.data.quick_replies).toEqual(['a'])
    expect(body.data.messages[0]).toMatchObject({ role: 'assistant', intent: 'price' })
  })

  test('takeover passes the caller as assignee; a lost race is 409', async () => {
    service.takeOver.mockResolvedValueOnce(session).mockRejectedValueOnce(new ConflictError('care_session_transition', 'x'))
    expect((await takeover(req('/x', {}), ctx)).status).toBe(200)
    expect(service.takeOver).toHaveBeenCalledWith('TC', ID, { id: 'u1', role: 'manager' })
    expect((await takeover(req('/x', {}), ctx)).status).toBe(409)
  })

  test('release and close pass the caller for the audit', async () => {
    service.release.mockResolvedValue({ ...session, status: 'open', assignedTo: null })
    service.close.mockResolvedValue({ ...session, status: 'closed' })
    expect((await release(req('/x', {}), ctx)).status).toBe(200)
    expect((await close(req('/x', {}), ctx)).status).toBe(200)
    expect(service.release).toHaveBeenCalledWith('TC', ID, { id: 'u1', role: 'manager' })
    expect(service.close).toHaveBeenCalledWith('TC', ID, { id: 'u1', role: 'manager' })
  })

  test('a reply by someone who does not hold the session is 409 care_session_not_yours', async () => {
    service.reply.mockRejectedValueOnce(new ConflictError('care_session_not_yours', 'x'))
    const res = await message(req('/x', { text: 'Chào' }), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('care_session_not_yours')
  })

  test('a staff message is 201; empty or oversized text is 400; a session not handed off is 409', async () => {
    service.reply.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ConflictError('care_session_transition', 'x'))
    expect((await message(req('/x', { text: ' Chào anh ' }), ctx)).status).toBe(201)
    expect(service.reply).toHaveBeenCalledWith('TC', ID, 'u1', 'Chào anh')
    expect((await message(req('/x', { text: 'Chào' }), ctx)).status).toBe(409)
    expect((await message(req('/x', { text: '   ' }), ctx)).status).toBe(400)
    expect((await message(req('/x', { text: 'a'.repeat(1001) }), ctx)).status).toBe(400)
    expect((await message(req('/x', {}), ctx)).status).toBe(400)
  })
})

describe('customer care switch', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    as('manager')
  })

  test('GET reads the switch for the cooperative of the caller (manager and officer)', async () => {
    careRepo.isCareEnabled.mockResolvedValue(true)
    as('officer')
    const res = await getCare(req('/api/agent/settings/care'), {})
    expect((await res.json()).data).toEqual({ enabled: true, can_edit: false })
    expect(careRepo.isCareEnabled).toHaveBeenCalledWith('TC')
  })

  test('PUT by the manager turns care on or off for the cooperative of the token', async () => {
    const res = await putCare(new Request('http://web/x', { method: 'PUT', body: JSON.stringify({ enabled: true }) }), {})
    expect(res.status).toBe(200)
    expect(careRepo.setCareEnabled).toHaveBeenCalledWith('TC', true, 'user:u1')
    expect((await res.json()).data).toEqual({ enabled: true, can_edit: true })
  })

  test('PUT by an officer is refused, and a non-boolean value is 400', async () => {
    as('officer')
    expect((await putCare(new Request('http://web/x', { method: 'PUT', body: JSON.stringify({ enabled: true }) }), {})).status).toBe(403)
    as('manager')
    expect((await putCare(new Request('http://web/x', { method: 'PUT', body: JSON.stringify({ enabled: 'yes' }) }), {})).status).toBe(400)
    expect(careRepo.setCareEnabled).not.toHaveBeenCalled()
  })
})

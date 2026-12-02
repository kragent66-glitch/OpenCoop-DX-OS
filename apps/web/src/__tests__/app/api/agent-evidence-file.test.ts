/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { GET } from '@/app/api/agent/proposals/[id]/evidence-file/route'
import { requireTenant } from '@/lib/api/tenant'

const findById = jest.fn()
const scanStatus = jest.fn()
const generateDownloadUrl = jest.fn()

jest.mock('@/auth', () => ({ auth: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/application/agent/autopilot/manager-activity', () => ({ touchManagerActivity: jest.fn() }))
jest.mock('@/infrastructure/db/agent/PrismaProposalRepository', () => ({ PrismaProposalRepository: jest.fn().mockImplementation(() => ({ findById })) }))
jest.mock('@/infrastructure/apps/MinioAppFileStore', () => ({ MinioAppFileStore: jest.fn().mockImplementation(() => ({ scanStatus })) }))
jest.mock('@/infrastructure/storage/minio-document.adapter', () => ({ MinioDocumentAdapter: jest.fn().mockImplementation(() => ({ generateDownloadUrl })) }))

const ID = '00000000-0000-0000-0000-000000000001'
const KEY = 'intake/ST/11111111-1111-1111-1111-111111111111.jpg'
const proposal = (rows: { table: string; id: string }[]) => ({ id: ID, htxCode: 'ST', evidence: { rows, sha256: 'x' } })
const call = (key: string | null = KEY, id = ID) =>
  GET(new Request(`http://web/api/agent/proposals/${id}/evidence-file${key === null ? '' : `?key=${encodeURIComponent(key)}`}`), { params: Promise.resolve({ id }) })
const body = async (res: Response) => (await res.json()) as { error: { code: string } }

describe('GET /api/agent/proposals/{id}/evidence-file', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(auth as jest.Mock).mockResolvedValue({ user: { id: 'm1', role: 'manager' } })
    ;(requireTenant as jest.Mock).mockResolvedValue({ userId: 'm1', role: 'manager', htxCode: 'ST', htxProfileId: 'p-st' })
    findById.mockResolvedValue(proposal([{ table: 'file', id: KEY }]))
    scanStatus.mockResolvedValue('clean')
    generateDownloadUrl.mockResolvedValue('https://files.example/obj?sig=1')
  })

  it('redirects a manager to a URL that lives 60 seconds when the file is clean', async () => {
    const res = await call()
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://files.example/obj?sig=1')
    expect(findById).toHaveBeenCalledWith('ST', ID)
    expect(generateDownloadUrl).toHaveBeenCalledWith(KEY, false, 60)
  })

  it('answers 404 to an accountant for a proposal whose kind does not list accountant', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'a1', role: 'accountant', htxCode: 'ST', htxProfileId: 'p-st' })
    findById.mockResolvedValueOnce({ ...proposal([{ table: 'file', id: KEY }]), kind: 'journal.approve' })
    expect((await call()).status).toBe(404)
    expect(generateDownloadUrl).not.toHaveBeenCalled()
  })

  it('lets an officer in and keeps a farmer out', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'o1', role: 'officer', htxCode: 'ST', htxProfileId: 'p-st' })
    expect((await call()).status).toBe(302)
    ;(requireTenant as jest.Mock).mockResolvedValueOnce({ userId: 'f1', role: 'farmer', htxCode: 'ST', htxProfileId: 'p-st' })
    expect((await call()).status).toBe(403)
    ;(auth as jest.Mock).mockResolvedValueOnce(null)
    expect((await call()).status).toBe(401)
  })

  it('says the scan is not finished with 409 FILE_PENDING_SCAN', async () => {
    scanStatus.mockResolvedValue('pending')
    const res = await call()
    expect(res.status).toBe(409)
    expect((await body(res)).error.code).toBe('FILE_PENDING_SCAN')
    expect(generateDownloadUrl).not.toHaveBeenCalled()
  })

  it('says the file was quarantined with 410 FILE_QUARANTINED', async () => {
    scanStatus.mockResolvedValue('quarantined')
    const res = await call()
    expect(res.status).toBe(410)
    expect((await body(res)).error.code).toBe('FILE_QUARANTINED')
    expect(generateDownloadUrl).not.toHaveBeenCalled()
  })

  it('answers 404 for a key of another cooperative, even when the proposal cites it', async () => {
    const other = 'intake/LB/11111111-1111-1111-1111-111111111111.jpg'
    findById.mockResolvedValue(proposal([{ table: 'file', id: other }]))
    const res = await call(other)
    expect(res.status).toBe(404)
    expect((await body(res)).error.code).toBe('NOT_FOUND')
    expect(scanStatus).not.toHaveBeenCalled()
  })

  it('answers 404 for a key the proposal does not cite, a row of another table, or no proposal', async () => {
    findById.mockResolvedValue(proposal([{ table: 'file', id: 'intake/ST/22222222-2222-2222-2222-222222222222.jpg' }]))
    expect((await call()).status).toBe(404)
    findById.mockResolvedValue(proposal([{ table: 'journal_entries', id: KEY }]))
    expect((await call()).status).toBe(404)
    findById.mockResolvedValue(null)
    expect((await call()).status).toBe(404)
    expect(scanStatus).not.toHaveBeenCalled()
  })

  it('refuses a missing key or a bad proposal id with 400', async () => {
    expect((await call(null)).status).toBe(400)
    expect((await call(KEY, 'not-a-uuid')).status).toBe(400)
  })
})

/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

const mockQuery = jest.fn()
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { $queryRaw: (...args: unknown[]) => mockQuery(...args) } }))
jest.mock('@/infrastructure/storage/minio-document.adapter', () => ({ MinioDocumentAdapter: jest.fn() }))

import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'

const modified = new Date('2026-11-30T01:00:00Z')
const stat = jest.fn()
const store = () => new MinioAppFileStore({ statDocument: stat } as never)

beforeEach(() => {
  jest.clearAllMocks()
  stat.mockResolvedValue({ etag: 'e1', lastModified: modified })
})

describe('MinioAppFileStore.scanStatus', () => {
  it('no row for the current etag is pending', async () => {
    mockQuery.mockResolvedValue([])
    expect(await store().scanStatus('k')).toBe('pending')
  })

  it('a clean row for the current etag and the same LastModified is clean', async () => {
    mockQuery.mockResolvedValue([{ status: 'clean', uploaded_at: new Date(modified) }])
    expect(await store().scanStatus('k')).toBe('clean')
  })

  it('a clean row whose LastModified differs (the object was replaced) is pending', async () => {
    mockQuery.mockResolvedValue([{ status: 'clean', uploaded_at: new Date('2026-11-30T00:00:00Z') }])
    expect(await store().scanStatus('k')).toBe('pending')
  })

  it.each(['infected', 'unscannable'])('a %s row for the current etag is quarantined', async (status) => {
    mockQuery.mockResolvedValue([{ status, uploaded_at: modified }])
    expect(await store().scanStatus('k')).toBe('quarantined')
  })

  it('the lookup is by the etag the object has now', async () => {
    mockQuery.mockResolvedValue([])
    stat.mockResolvedValue({ etag: 'e2', lastModified: modified })
    await store().scanStatus('k')
    expect(mockQuery.mock.calls[0].slice(1)).toEqual(['agrimarket-private', 'k', 'e2'])
  })

  it('no object: a non-clean newest row is quarantined, a clean row or no row is pending', async () => {
    stat.mockResolvedValue(null)
    mockQuery.mockResolvedValueOnce([{ status: 'infected' }])
    expect(await store().scanStatus('k')).toBe('quarantined')
    mockQuery.mockResolvedValueOnce([{ status: 'clean' }])
    expect(await store().scanStatus('k')).toBe('pending')
    mockQuery.mockResolvedValueOnce([])
    expect(await store().scanStatus('k')).toBe('pending')
  })
})

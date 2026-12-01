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

describe('MinioAppFileStore.exists and putContent', () => {
  it('exists is true when the object has a stat and false when there is none', async () => {
    expect(await store().exists('k')).toBe(true)
    stat.mockResolvedValue(null)
    expect(await store().exists('k')).toBe(false)
  })

  it('putContent writes exactly the given bytes, with their type, through the document adapter', async () => {
    const upload = jest.fn().mockResolvedValue(undefined)
    const backing = Uint8Array.from([9, 9, 1, 2, 3, 9])
    const view = backing.subarray(2, 5) // a view into a larger buffer: only its own bytes may be written
    await new MinioAppFileStore({ uploadDocument: upload } as never).putContent('apps/a/TC/u/x.png', view, 'image/png')
    expect(upload).toHaveBeenCalledTimes(1)
    const [key, buffer, type] = upload.mock.calls[0]
    expect(key).toBe('apps/a/TC/u/x.png')
    expect(Array.from(buffer as Buffer)).toEqual([1, 2, 3])
    expect(type).toBe('image/png')
  })
})

describe('MinioAppFileStore.readCleanContent', () => {
  const download = jest.fn()
  const reader = () => new MinioAppFileStore({ statDocument: stat, downloadDocument: download } as never)
  const object = { etag: 'e1', lastModified: modified, size: 3, contentType: 'image/png' }

  beforeEach(() => {
    stat.mockResolvedValue(object)
    download.mockResolvedValue(Buffer.from([1, 2, 3]))
    mockQuery.mockResolvedValue([{ status: 'clean', uploaded_at: new Date(modified) }])
  })

  it('returns the bytes and stored type of the clean object', async () => {
    const got = await reader().readCleanContent('k', 10)
    expect(got).toEqual({ bytes: Buffer.from([1, 2, 3]), contentType: 'image/png' })
  })

  it('not_clean without reading when the object is pending or missing', async () => {
    mockQuery.mockResolvedValue([])
    expect(await reader().readCleanContent('k', 10)).toBe('not_clean')
    stat.mockResolvedValue(null)
    expect(await reader().readCleanContent('k', 10)).toBe('not_clean')
    expect(download).not.toHaveBeenCalled()
  })

  it('too_large without reading when the object is over the cap', async () => {
    expect(await reader().readCleanContent('k', 2)).toBe('too_large')
    expect(download).not.toHaveBeenCalled()
  })

  it('not_clean when the object was replaced during the read (another etag after the download)', async () => {
    stat.mockResolvedValueOnce(object).mockResolvedValueOnce({ ...object, etag: 'e2' })
    expect(await reader().readCleanContent('k', 10)).toBe('not_clean')
  })
})

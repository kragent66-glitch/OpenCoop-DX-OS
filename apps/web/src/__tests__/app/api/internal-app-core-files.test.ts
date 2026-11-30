/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

// The routes run the real requireAppCaller; only the infrastructure behind it is replaced.
const mockFindManifest = jest.fn()
const mockIsEnabledFor = jest.fn()
jest.mock('@/infrastructure/db/repositories/prisma-installed-app-repository', () => ({
  PrismaInstalledAppRepository: jest.fn().mockImplementation(() => ({
    findManifest: (id: string) => mockFindManifest(id),
    isEnabledFor: (id: string, htx: string) => mockIsEnabledFor(id, htx),
  })),
}))
jest.mock('@/infrastructure/auth/agent-token-verifier', () => ({
  HTX_CODE_RE: /^[A-Z0-9_-]{1,20}$/,
  KeycloakUserTokenVerifier: jest.fn().mockImplementation(() => ({ verify: jest.fn() })),
}))
const mockFindByCode = jest.fn()
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: (code: string) => mockFindByCode(code) })),
}))
const mockUploadUrl = jest.fn()
const mockScanStatus = jest.fn()
const mockDownloadUrl = jest.fn()
jest.mock('@/infrastructure/apps/MinioAppFileStore', () => ({
  MinioAppFileStore: jest.fn().mockImplementation(() => ({
    createUploadUrl: (...args: unknown[]) => mockUploadUrl(...args),
    scanStatus: (...args: unknown[]) => mockScanStatus(...args),
    createDownloadUrl: (...args: unknown[]) => mockDownloadUrl(...args),
  })),
}))

import { POST as createFile } from '@/app/api/internal/app-core/[appId]/files/route'
import { GET as fileStatus } from '@/app/api/internal/app-core/[appId]/files/status/route'
import { POST as downloadUrl } from '@/app/api/internal/app-core/[appId]/files/download-url/route'

const SECRET = 'test-gateway-secret'
const APP = 'db-app'
const UUID = '0b0a1c52-6f0e-4c27-9a53-1b1d6d0a7d11'
const headers = { 'x-dxos-gateway': SECRET, 'x-dxos-htx': 'TC', 'content-type': 'application/json' }
const params = { params: Promise.resolve({ appId: APP }) }
const base = `http://web/api/internal/app-core/${APP}/files`

const create = (body: unknown) => createFile(new Request(base, { method: 'POST', body: JSON.stringify(body), headers }), params)
const status = (key: string) => fileStatus(new Request(`${base}/status?key=${encodeURIComponent(key)}`, { headers }), params)
const download = (body: unknown) =>
  downloadUrl(new Request(`${base}/download-url`, { method: 'POST', body: JSON.stringify(body), headers }), params)

const valid = { filename: 'Phiếu cân 1.JPG', content_type: 'image/jpeg', size_bytes: 1000 }
const own = `apps/${APP}/TC/${UUID}/phieu-can-1.jpg`

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.clearAllMocks()
  mockFindManifest.mockResolvedValue({ id: APP, requires: { core: '>=1.27.0', services: ['files'] } })
  mockIsEnabledFor.mockResolvedValue(true)
  mockFindByCode.mockResolvedValue({ id: 'htx-tc' })
  mockUploadUrl.mockResolvedValue('http://minio/put?sig=1')
  mockScanStatus.mockResolvedValue('pending')
  mockDownloadUrl.mockResolvedValue('http://minio/get?sig=2')
})

describe('POST /files', () => {
  it('201 with a key the core built from the context, an upload URL and 300 seconds', async () => {
    const res = await create(valid)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.key).toMatch(new RegExp(`^apps/${APP}/TC/[0-9a-f-]{36}/phieu-can-1\\.jpg$`))
    expect(body).toMatchObject({ upload_url: 'http://minio/put?sig=1', expires_in: 300 })
    expect(mockUploadUrl).toHaveBeenCalledWith(body.key, 300)
  })

  it('takes the cooperative from the context, never from the body', async () => {
    const res = await create({ ...valid, htx_code: 'LB', key: 'apps/other/LB/x/y.jpg' })
    expect((await res.json()).key).toMatch(new RegExp(`^apps/${APP}/TC/`))
  })

  it.each([
    ['a type that is not allowed', { ...valid, content_type: 'application/x-msdownload' }, 'content_type'],
    ['a size over 50 MB', { ...valid, size_bytes: 52428801 }, 'size_bytes'],
    ['a size of 0', { ...valid, size_bytes: 0 }, 'size_bytes'],
    ['a name that is only ../', { ...valid, filename: '../' }, 'filename'],
    ['a name that is only dots', { ...valid, filename: '..' }, 'filename'],
  ])('400 for %s, naming the field, and no URL is made', async (_name, body, field) => {
    const res = await create(body)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(field)
    expect(mockUploadUrl).not.toHaveBeenCalled()
  })

  it('cleans the name: lower case, no accents, runs of other characters become one dash, dots and extension kept (the name is one path segment)', async () => {
    const res = await create({ ...valid, filename: '  Hóa đơn (Đợt 2)/../Bản_gốc.PDF ', content_type: 'application/pdf' })
    expect((await res.json()).key).toMatch(/\/hoa-don-dot-2-\.\.-ban-goc\.pdf$/)
  })

  it.each([
    ['a name with no Latin letters', '报告.pdf', 'file.pdf'],
    ['a name that is only an extension', '.pdf', 'file.pdf'],
    ['a compatibility ligature', 'ﬁle.pdf', 'file.pdf'],
  ])('%s keeps its extension and gets the stem `file` where the stem is empty', async (_n, filename, expected) => {
    const res = await create({ ...valid, filename, content_type: 'application/pdf' })
    expect(res.status).toBe(201)
    expect((await res.json()).key).toMatch(new RegExp(`/${expected.replace('.', '\\.')}$`))
  })

  it('400 for a name with no usable stem and no usable extension', async () => {
    expect((await create({ ...valid, filename: '报告' })).status).toBe(400)
    expect((await create({ ...valid, filename: '.' })).status).toBe(400)
  })

  it('403 SERVICE_NOT_DECLARED when the app did not declare files', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['audit'] } })
    const res = await create(valid)
    expect(res.status).toBe(403)
    expect(mockUploadUrl).not.toHaveBeenCalled()
  })
})

describe.each([
  ['GET /files/status', (key: string) => status(key)],
  ['POST /files/download-url', (key: string) => download({ key })],
])('%s refuses a key outside the caller\'s own area', (_name, call) => {
  it.each([
    ['another app', `apps/other-app/TC/${UUID}/a.jpg`],
    ['another cooperative', `apps/${APP}/LB/${UUID}/a.jpg`],
    ['a prefix that only starts like ours', `apps/${APP}/TCX/${UUID}/a.jpg`],
    ['a path that climbs out', `apps/${APP}/TC/../../other-app/TC/a.jpg`],
    ['a key outside apps/', `documents/TC/a.jpg`],
  ])('403 for %s, before storage is touched', async (_n, key) => {
    const res = await call(key)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('KEY_NOT_OWNED')
    expect(mockScanStatus).not.toHaveBeenCalled()
    expect(mockDownloadUrl).not.toHaveBeenCalled()
  })
})

describe('GET /files/status', () => {
  it.each(['pending', 'clean', 'quarantined'])('answers %s as the store reports it', async (state) => {
    mockScanStatus.mockResolvedValue(state)
    const res = await status(own)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: state })
    expect(mockScanStatus).toHaveBeenCalledWith(own)
  })

  it('400 when key is missing', async () => {
    const res = await fileStatus(new Request(`${base}/status`, { headers }), params)
    expect(res.status).toBe(400)
  })
})

describe('POST /files/download-url', () => {
  it.each(['pending', 'quarantined'])('409 FILE_NOT_CLEAN while %s, with no URL made', async (state) => {
    mockScanStatus.mockResolvedValue(state)
    const res = await download({ key: own })
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('FILE_NOT_CLEAN')
    expect(mockDownloadUrl).not.toHaveBeenCalled()
  })

  it('400 naming key for a body that is null, a list or has no key', async () => {
    for (const body of [null, [], {}, { key: 5 }]) {
      const res = await download(body)
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toContain('key')
    }
  })

  it('200 with a download URL once the file is clean', async () => {
    mockScanStatus.mockResolvedValue('clean')
    const res = await download({ key: own })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ download_url: 'http://minio/get?sig=2' })
    expect(mockDownloadUrl).toHaveBeenCalledWith(own)
  })
})

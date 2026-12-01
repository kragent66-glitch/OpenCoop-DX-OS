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
const mockExists = jest.fn()
const mockPutContent = jest.fn()
const mockReadClean = jest.fn()
jest.mock('@/infrastructure/apps/MinioAppFileStore', () => ({
  MinioAppFileStore: jest.fn().mockImplementation(() => ({
    createUploadUrl: (...args: unknown[]) => mockUploadUrl(...args),
    scanStatus: (...args: unknown[]) => mockScanStatus(...args),
    createDownloadUrl: (...args: unknown[]) => mockDownloadUrl(...args),
    exists: (...args: unknown[]) => mockExists(...args),
    putContent: (...args: unknown[]) => mockPutContent(...args),
    readCleanContent: (...args: unknown[]) => mockReadClean(...args),
  })),
}))

import { POST as createFile } from '@/app/api/internal/app-core/[appId]/files/route'
import { GET as fileStatus } from '@/app/api/internal/app-core/[appId]/files/status/route'
import { POST as downloadUrl } from '@/app/api/internal/app-core/[appId]/files/download-url/route'
import { GET as getContent, PUT as putContent } from '@/app/api/internal/app-core/[appId]/files/content/route'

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
  mockExists.mockResolvedValue(false)
  mockPutContent.mockResolvedValue(undefined)
  mockReadClean.mockResolvedValue('not_clean')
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

const fetchContent = (key: string) =>
  getContent(new Request(`${base}/content?key=${encodeURIComponent(key)}`, { headers }), params)

describe.each([
  ['GET /files/status', (key: string) => status(key)],
  ['POST /files/download-url', (key: string) => download({ key })],
  ['GET /files/content', (key: string) => fetchContent(key)],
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
    expect(mockReadClean).not.toHaveBeenCalled()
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

// A real 1x1 PNG and the first bytes of other types.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
const PDF = new TextEncoder().encode('%PDF-1.7\n%...')
const content = (key: string, body: BodyInit | null, type = 'image/png', extra: Record<string, string> = {}) =>
  putContent(new Request(`${base}/content?key=${encodeURIComponent(key)}`, {
    method: 'PUT', body, headers: { ...headers, 'content-type': type, ...extra },
    // Node's fetch needs this to send a streamed body.
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit), params)

describe('PUT /files/content', () => {
  it('201 writes the bytes under the key with their type, and the file waits for the scanner', async () => {
    const res = await content(own, PNG)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ key: own, size_bytes: PNG.byteLength, status: 'pending' })
    expect(mockPutContent).toHaveBeenCalledTimes(1)
    const [key, bytes, type] = mockPutContent.mock.calls[0]
    expect(key).toBe(own)
    expect(Array.from(bytes as Uint8Array)).toEqual(Array.from(PNG))
    expect(type).toBe('image/png')
  })

  it.each([
    ['a JPEG', JPEG, 'image/jpeg'],
    ['a PDF', PDF, 'application/pdf'],
    ['a CSV with a charset parameter', new TextEncoder().encode('ma_ao,kg\nA1,12\n'), 'text/csv; charset=utf-8'],
  ])('201 for %s', async (_n, body, type) => {
    expect((await content(own, body, type)).status).toBe(201)
  })

  it.each([
    ['another app', `apps/other-app/TC/${UUID}/a.png`],
    ['another cooperative', `apps/${APP}/LB/${UUID}/a.png`],
    ['a path that climbs out', `apps/${APP}/TC/../../other-app/TC/a.png`],
  ])('403 for a key of %s, before storage is touched', async (_n, key) => {
    const res = await content(key, PNG)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('KEY_NOT_OWNED')
    expect(mockExists).not.toHaveBeenCalled()
    expect(mockPutContent).not.toHaveBeenCalled()
  })

  it('409 FILE_EXISTS for a key that already holds a file: bytes the scanner judged are never replaced', async () => {
    mockExists.mockResolvedValue(true)
    const res = await content(own, PNG)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('FILE_EXISTS')
    expect(mockPutContent).not.toHaveBeenCalled()
  })

  it.each([
    ['a type that is not allowed', PNG, 'application/x-msdownload'],
    ['no type', PNG, ''],
    ['PNG bytes labelled as JPEG', PNG, 'image/jpeg'],
    ['text labelled as PDF', new TextEncoder().encode('hello'), 'application/pdf'],
    ['a CSV with NUL bytes', Uint8Array.from([0x61, 0, 0x62]), 'text/csv'],
    ['an empty body', new Uint8Array(), 'image/png'],
  ])('400 for %s, and nothing is written', async (_n, body, type) => {
    const res = await content(own, body, type)
    expect(res.status).toBe(400)
    expect(mockPutContent).not.toHaveBeenCalled()
  })

  it('413 for a Content-Length over 10 MB, before the body is read', async () => {
    const res = await content(own, PNG, 'image/png', { 'content-length': String(10 * 1024 * 1024 + 1) })
    expect(res.status).toBe(413)
    expect((await res.json()).error.code).toBe('FILE_TOO_LARGE')
    expect(mockExists).not.toHaveBeenCalled()
  })

  it('413 for a streamed body that passes 10 MB whatever Content-Length says', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    chunk.set(PNG)
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > 11) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const res = await content(own, stream, 'image/png')
    expect(res.status).toBe(413)
    expect(sent).toBeLessThan(13) // reading stopped once the limit was passed
    expect(mockPutContent).not.toHaveBeenCalled()
  })

  it('400 when the key is missing', async () => {
    const res = await putContent(new Request(`${base}/content`, { method: 'PUT', body: PNG, headers: { ...headers, 'content-type': 'image/png' } }), params)
    expect(res.status).toBe(400)
  })

  it('403 SERVICE_NOT_DECLARED when the app did not declare files', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['audit'] } })
    expect((await content(own, PNG)).status).toBe(403)
    expect(mockPutContent).not.toHaveBeenCalled()
  })
})

describe('GET /files/content', () => {
  it('200 with the bytes and stored type of a clean file, never cached or sniffed', async () => {
    mockReadClean.mockResolvedValue({ bytes: PNG, contentType: 'image/png' })
    const res = await fetchContent(own)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('content-length')).toBe(String(PNG.byteLength))
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(PNG))
    expect(mockReadClean).toHaveBeenCalledWith(own, 10 * 1024 * 1024)
  })

  it('409 FILE_NOT_CLEAN while the file is pending, quarantined, missing or was replaced', async () => {
    const res = await fetchContent(own)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('FILE_NOT_CLEAN')
  })

  it('413 FILE_TOO_LARGE over the cap of PUT', async () => {
    mockReadClean.mockResolvedValue('too_large')
    const res = await fetchContent(own)
    expect(res.status).toBe(413)
    expect((await res.json()).error.code).toBe('FILE_TOO_LARGE')
  })

  it('a stored type outside the six is served as application/octet-stream', async () => {
    mockReadClean.mockResolvedValue({ bytes: PNG, contentType: 'text/html' })
    expect((await fetchContent(own)).headers.get('content-type')).toBe('application/octet-stream')
  })

  it('400 when the key is missing', async () => {
    expect((await getContent(new Request(`${base}/content`, { headers }), params)).status).toBe(400)
  })

  it('403 SERVICE_NOT_DECLARED when the app did not declare files', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['audit'] } })
    expect((await fetchContent(own)).status).toBe(403)
    expect(mockReadClean).not.toHaveBeenCalled()
  })
})

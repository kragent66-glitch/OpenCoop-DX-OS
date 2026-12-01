/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { POST as postWebhook } from '@/app/api/public/zalo/webhook/route'
import { POST as postLink, DELETE as deleteLink } from '@/app/api/zalo/link/route'
import { GET as getLinkStatus } from '@/app/api/zalo/link/status/route'
import { GET as getPending } from '@/app/api/internal/zalo/media/pending/route'
import { POST as postMedia } from '@/app/api/internal/zalo/media/route'
import { PUT as putAdminCredentials, GET as getAdminCredentials } from '@/app/api/platform/zalo/credentials/route'
import { ZaloCredentialService } from '@/application/zalo/ZaloCredentialService'
import { encryptToken, decryptToken } from '@/infrastructure/crypto/zalo-token-cipher'
import { verifyAndParseZaloEvent } from '@/domain/zalo/webhook-signature'
import { isPublicApiPath } from '@/lib/contracts/public-resource-path'
import { requireTenant } from '@/lib/api/tenant'
import { requirePlatformAdmin } from '@/lib/api/platform'
import { FakeZaloRepository } from '../../../../__tests__/__mocks__/zalo-fakes'
import { FakeZaloInboundRepository } from '../../../../__tests__/__mocks__/zalo-inbound-fakes'

const state = { creds: new FakeZaloRepository(), inbound: new FakeZaloInboundRepository(), now: new Date(), verified: true }

jest.mock('@/lib/api/internal-zalo-auth', () => ({ requireZaloCaller: jest.fn() }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn() }))
jest.mock('@/lib/api/platform', () => ({ requirePlatformAdmin: jest.fn() }))
jest.mock('@/auth', () => ({ auth: jest.fn(async () => ({ user: { name: 'Lê Thị Hoa' } })) }))
jest.mock('@/domain/zalo/webhook-signature', () => ({
  verifyAndParseZaloEvent: jest.fn(),
  get ZALO_INBOUND_VERIFIED() { return state.verified },
}))
jest.mock('@/application/zalo/zalo-services', () => {
  const { ZaloCredentialService: Creds } = jest.requireActual('@/application/zalo/ZaloCredentialService')
  const { ZaloLinkService: Links } = jest.requireActual('@/application/zalo/ZaloLinkService')
  const { ZaloWebhookService: Hook } = jest.requireActual('@/application/zalo/ZaloWebhookService')
  const { encryptToken: enc, decryptToken: dec } = jest.requireActual('@/infrastructure/crypto/zalo-token-cipher')
  return {
    zaloCredentials: () => new Creds(state.creds, { encrypt: enc, decrypt: dec }),
    zaloInboundRepository: () => state.inbound,
    zaloLinkService: () => new Links(state.inbound, () => state.now),
    zaloWebhookService: () => new Hook(state.inbound, undefined, () => state.now),
  }
})

const verify = verifyAndParseZaloEvent as jest.Mock
const post = (body: string, headers: Record<string, string> = {}) => new Request('http://x/api/public/zalo/webhook', { method: 'POST', body, headers })
const json = (method: string, body?: unknown) => new Request('http://x/r', { method, body: body === undefined ? undefined : JSON.stringify(body) })
const textEvent = (msgId: string, at = state.now.getTime()) => ({ status: 'ok', event: { msgId, zaloUserId: 'z-1', kind: 'text', text: 'chào', imageUrl: null, timestampMs: at } })
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64')

beforeEach(() => {
  jest.clearAllMocks()
  process.env.DXOS_ZALO_TOKEN_KEY = 'b'.repeat(64)
  state.creds = new FakeZaloRepository()
  state.inbound = new FakeZaloInboundRepository()
  state.now = new Date('2026-12-01T03:00:00Z')
  state.verified = true
})

async function configure() {
  await new ZaloCredentialService(state.creds, { encrypt: encryptToken, decrypt: decryptToken })
    .save({ access_token: 'a', refresh_token: 'b', expires_at: '2026-12-02T00:00:00Z' }, 'admin', { appId: '1234', webhookSecret: 'sekret' })
}

describe('POST /api/public/zalo/webhook', () => {
  it('is a public path, so the session middleware lets Zalo through', () => {
    expect(isPublicApiPath('/api/public/zalo/webhook')).toBe(true)
  })

  it('refuses a body of 65 537 bytes with 413 and reads a body of 65 536 bytes', async () => {
    await configure()
    verify.mockReturnValue({ status: 'ok', event: null })
    expect((await postWebhook(post('x'.repeat(65_537)), undefined)).status).toBe(413)
    expect((await postWebhook(post('x'.repeat(65_536)), undefined)).status).toBe(200)
    expect((await postWebhook(post('x', { 'content-length': '70000' }), undefined)).status).toBe(413)
  })

  it('stops reading a body with no Content-Length at 65 537 bytes', async () => {
    await configure()
    verify.mockReturnValue({ status: 'ok', event: null })
    let pulled = 0
    const chunk = new Uint8Array(16_384).fill(120)
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { pulled += chunk.length; controller.enqueue(chunk) } })
    const request = new Request('http://x/api/public/zalo/webhook', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    expect((await postWebhook(request, undefined)).status).toBe(413)
    expect(pulled).toBeLessThanOrEqual(65_536 + 3 * 16_384) // a few chunks of read-ahead, never the endless stream
    expect(verify).not.toHaveBeenCalled()
  })

  it('refuses every request with 503 ZALO_INBOUND_NOT_VERIFIED while the formula is unconfirmed, and writes nothing', async () => {
    await configure()
    verify.mockReturnValue({ status: 'not_verified' })
    const res = await postWebhook(post('{}'), undefined)
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('ZALO_INBOUND_NOT_VERIFIED')
    expect(state.inbound.inbound).toHaveLength(0)
  })

  it('answers 503 too when the app id and signing key are not set, without calling the verifier', async () => {
    const res = await postWebhook(post('{}'), undefined)
    expect(res.status).toBe(503)
    expect(verify).not.toHaveBeenCalled()
  })

  it('answers 401 for a bad signature and 401 for a timestamp outside five minutes', async () => {
    await configure()
    verify.mockReturnValueOnce({ status: 'bad_signature' })
    expect((await postWebhook(post('{}'), undefined)).status).toBe(401)
    verify.mockReturnValueOnce(textEvent('old', state.now.getTime() - 301_000))
    expect((await postWebhook(post('{}'), undefined)).status).toBe(401)
    expect(state.inbound.inbound).toHaveLength(0)
  })

  it('answers 200 {} for an accepted, a duplicate and an ignored event', async () => {
    await configure()
    verify.mockReturnValueOnce(textEvent('m1')).mockReturnValueOnce(textEvent('m1')).mockReturnValueOnce({ status: 'ok', event: null })
    for (let i = 0; i < 3; i++) {
      const res = await postWebhook(post('{}'), undefined)
      expect([res.status, await res.json()]).toEqual([200, {}])
    }
    expect(state.inbound.inbound).toHaveLength(1)
  })

  it('hands the pure verifier the app id, the raw body, the headers and the decrypted key', async () => {
    await configure()
    verify.mockReturnValue({ status: 'ok', event: null })
    await postWebhook(post('{"a":1}', { 'x-test': '1' }), undefined)
    const input = verify.mock.calls[0][0]
    expect([input.appId, input.rawBody, input.secret, input.headers.get('x-test')]).toEqual(['1234', '{"a":1}', 'sekret', '1'])
  })
})

describe('link routes', () => {
  it('issues a 16 character code expiring in ten minutes, links on the code and unlinks', async () => {
    ;(requireTenant as jest.Mock).mockResolvedValue({ userId: 'kc-1', role: 'farmer', htxCode: 'ST', htxProfileId: 'h' })
    await configure()
    const res = await postLink(json('POST'), undefined)
    const { data } = await res.json()
    expect(res.status).toBe(201)
    expect(data.code).toHaveLength(16)
    expect(data.expires_at).toBe(new Date(state.now.getTime() + 600_000).toISOString())
    expect((await (await getLinkStatus(json('GET'), undefined)).json()).data).toEqual({ linked: false, linked_at: null, available: true })
    verify.mockReturnValue({ status: 'ok', event: { msgId: 'c1', zaloUserId: 'z-1', kind: 'text', text: data.code, imageUrl: null, timestampMs: state.now.getTime() } })
    await postWebhook(post('{}'), undefined)
    expect((await (await getLinkStatus(json('GET'), undefined)).json()).data.linked).toBe(true)
    expect((await (await deleteLink(json('DELETE'), undefined)).json()).data).toEqual({ unlinked: true })
    expect((await (await getLinkStatus(json('GET'), undefined)).json()).data.linked).toBe(false)
  })
})

describe('link availability', () => {
  const signIn = () => (requireTenant as jest.Mock).mockResolvedValue({ userId: 'kc-1', role: 'farmer', htxCode: 'ST', htxProfileId: 'h' })
  const status = async () => (await (await getLinkStatus(json('GET'), undefined)).json()).data

  it('is unavailable until the app id, the key AND the confirmed seam are all there', async () => {
    signIn()
    expect((await status()).available).toBe(false) // nothing configured
    await configure()
    state.verified = false
    expect((await status()).available).toBe(false) // configured, seam not confirmed
    state.verified = true
    expect((await status()).available).toBe(true)
  })

  it('refuses a code with 409 ZALO_INBOUND_UNAVAILABLE and writes no code row while unavailable', async () => {
    signIn()
    await configure()
    state.verified = false
    const res = await postLink(json('POST'), undefined)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('ZALO_INBOUND_UNAVAILABLE')
    expect(state.inbound.codes.size).toBe(0)
    state.verified = true
    state.creds = new FakeZaloRepository() // no app id and key
    expect((await postLink(json('POST'), undefined)).status).toBe(409)
    expect(state.inbound.codes.size).toBe(0)
  })

  it('still lets a member unlink while unavailable', async () => {
    signIn()
    state.verified = false
    expect((await (await deleteLink(json('DELETE'), undefined)).json()).data).toEqual({ unlinked: false })
  })
})

describe('relay media routes', () => {
  const seed = async (id: string, url: string | null = 'https://cdn.example/a.png') => { await state.inbound.recordInbound({ msgId: id, zaloUserId: 'z-1', kind: 'image', imageUrl: url }, state.now) }

  it('leases pending images once, up to the limit, and never one without a URL', async () => {
    await seed('i1'); await seed('i2'); await seed('i3', null)
    const first = (await (await getPending(new Request('http://x/p?limit=1'), undefined)).json()).data.items
    expect(first).toEqual([{ msg_id: 'i1', image_url: 'https://cdn.example/a.png' }])
    const rest = (await (await getPending(new Request('http://x/p?limit=10'), undefined)).json()).data.items
    expect(rest.map((i: { msg_id: string }) => i.msg_id)).toEqual(['i2'])
  })

  it('accepts a PNG, fails a GIF behind a JPEG label, and 404s for a row that is not leased', async () => {
    await seed('i1'); await seed('i2')
    await getPending(new Request('http://x/p?limit=2'), undefined)
    expect((await (await postMedia(json('POST', { msg_id: 'i1', photo: { mime_type: 'image/png', data_base64: PNG } }), undefined)).json()).data).toEqual({ status: 'done' })
    const gif = Buffer.from('GIF89a....').toString('base64')
    expect((await (await postMedia(json('POST', { msg_id: 'i2', photo: { mime_type: 'image/jpeg', data_base64: gif } }), undefined)).json()).data).toEqual({ status: 'failed', reason: 'bad_type' })
    expect((await postMedia(json('POST', { msg_id: 'i1', photo: { mime_type: 'image/png', data_base64: PNG } }), undefined)).status).toBe(404)
  })

  it('records the relay reason for a refused download and refuses a body with both photo and error', async () => {
    await seed('i1'); await seed('i2')
    await getPending(new Request('http://x/p?limit=2'), undefined)
    expect((await (await postMedia(json('POST', { msg_id: 'i1', photo_error: 'too_large' }), undefined)).json()).data).toEqual({ status: 'failed', reason: 'too_large' })
    expect((await postMedia(json('POST', { msg_id: 'i2', photo_error: 'bad_type', photo: { mime_type: 'image/png', data_base64: PNG } }), undefined)).status).toBe(400)
  })

  it('treats 5 MB + 1 byte as too large even when the relay did not notice', async () => {
    await seed('i1')
    await getPending(new Request('http://x/p?limit=1'), undefined)
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024 - 2)]).toString('base64')
    expect(Buffer.from(big, 'base64').length).toBe(5 * 1024 * 1024 + 1)
    expect((await (await postMedia(json('POST', { msg_id: 'i1', photo: { mime_type: 'image/jpeg', data_base64: big } }), undefined)).json()).data).toEqual({ status: 'failed', reason: 'too_large' })
  })
})

describe('platform admin credentials', () => {
  it('saves the app id and signing key, never returns the key, and a token refresh keeps them', async () => {
    ;(requirePlatformAdmin as jest.Mock).mockResolvedValue({ userId: 'admin-1' })
    const body = { access_token: 'aaaa1111', refresh_token: 'r', expires_at: '2026-12-02T00:00:00Z', app_id: '1234', webhook_secret: 'sekret' }
    const put = await (await putAdminCredentials(json('PUT', body), undefined)).json()
    expect(put.data).toMatchObject({ app_id: '1234', webhook_secret_configured: true })
    expect(JSON.stringify(put)).not.toContain('sekret')
    await new ZaloCredentialService(state.creds, { encrypt: encryptToken, decrypt: decryptToken }).save({ access_token: 'new', refresh_token: 'r2', expires_at: '2026-12-03T00:00:00Z' }, 'service:zalo')
    const get = await (await getAdminCredentials(json('GET'), undefined)).json()
    expect(get.data).toMatchObject({ app_id: '1234', webhook_secret_configured: true, access_token_last4: 'new' })
    expect(state.creds.stored?.webhookSecretEnc).not.toContain('sekret')
  })

  it('refuses an app id with spaces or over 64 characters', async () => {
    ;(requirePlatformAdmin as jest.Mock).mockResolvedValue({ userId: 'admin-1' })
    const bad = (app_id: string) => putAdminCredentials(json('PUT', { access_token: 'a', refresh_token: 'r', expires_at: '2026-12-02T00:00:00Z', app_id }), undefined)
    expect((await bad('x y')).status).toBe(400)
    expect((await bad('a'.repeat(65))).status).toBe(400)
    expect((await bad('app_1-Z')).status).toBe(200) // the shape of an app id is not confirmed, so letters are allowed
  })
})

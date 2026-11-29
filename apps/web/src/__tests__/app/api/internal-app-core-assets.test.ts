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
jest.mock('@/infrastructure/db/farm/PrismaHtxProfileRepository', () => ({
  PrismaHtxProfileRepository: jest.fn().mockImplementation(() => ({ findByCode: () => Promise.resolve({ id: 'htx-tc' }) })),
}))
const repo = {
  findOwnedKind: jest.fn(),
  upsert: jest.fn(),
  list: jest.fn(),
  deactivate: jest.fn(),
  readings: jest.fn(),
  entities: jest.fn(),
}
// The route builds its repository when it loads, before `repo` exists, so each method looks `repo` up on call.
jest.mock('@/infrastructure/db/apps/PrismaAppAssetRepository', () => ({
  PrismaAppAssetRepository: jest.fn().mockImplementation(() =>
    Object.fromEntries(
      ['findOwnedKind', 'upsert', 'list', 'deactivate', 'readings', 'entities'].map((name) => [
        name,
        (...args: unknown[]) => (repo as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args),
      ]),
    ),
  ),
}))

import { readFileSync } from 'fs'
import { join } from 'path'
import { ConflictError } from '@/domain/errors'
import { GET as listAssets } from '@/app/api/internal/app-core/[appId]/assets/route'
import { PUT as putAsset, DELETE as deleteAsset } from '@/app/api/internal/app-core/[appId]/assets/[kind]/[code]/route'
import { GET as getReadings } from '@/app/api/internal/app-core/[appId]/assets/[kind]/[code]/readings/route'
import { GET as getEntities } from '@/app/api/internal/app-core/[appId]/ngsi-ld/entities/route'

const SECRET = 'test-gateway-secret'
const APP = 'hello-node'
const TANK = {
  kind: 'sample_tank',
  ngsiType: 'Tank',
  sensors: [{ name: 'level', unit: 'cm', min: 0, max: 300 }],
}

function request(path: string, init: RequestInit = {}, headers: Record<string, string> = { 'x-dxos-htx': 'TC' }) {
  return new Request(`http://web/api/internal/app-core/${APP}${path}`, {
    ...init,
    headers: { 'x-dxos-gateway': SECRET, 'content-type': 'application/json', ...headers },
  })
}
const put = (kind: string, code: string, body: unknown = { name_vi: 'Bể 1', attributes: { capacity_l: 500 } }, headers?: Record<string, string>) =>
  putAsset(request(`/assets/${kind}/${code}`, { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) }, headers), {
    params: Promise.resolve({ appId: APP, kind, code }),
  })
const del = (kind: string, code: string) =>
  deleteAsset(request(`/assets/${kind}/${code}`, { method: 'DELETE' }), { params: Promise.resolve({ appId: APP, kind, code }) })
const list = (query = '') => listAssets(request(`/assets${query}`), { params: Promise.resolve({ appId: APP }) })
const readings = (query = '', kind = 'sample_tank', code = 'T1') =>
  getReadings(request(`/assets/${kind}/${code}/readings${query}`), { params: Promise.resolve({ appId: APP, kind, code }) })
const entities = (query = '') => getEntities(request(`/ngsi-ld/entities${query}`), { params: Promise.resolve({ appId: APP }) })

beforeEach(() => {
  process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  jest.resetAllMocks()
  mockFindManifest.mockResolvedValue({ id: APP, telemetry: { asset_types: [{ kind: 'sample_tank' }] } })
  mockIsEnabledFor.mockResolvedValue(true)
  repo.findOwnedKind.mockImplementation(async (_app: string, kind: string) => (kind === 'sample_tank' ? TANK : null))
  repo.upsert.mockResolvedValue({ created: true })
  repo.list.mockResolvedValue([])
  repo.deactivate.mockResolvedValue(true)
  repo.readings.mockResolvedValue([])
  repo.entities.mockResolvedValue([])
})

describe('PUT /assets/{kind}/{code}', () => {
  it('201 on the first call, 200 on the second, and the repository gets the htx of the context', async () => {
    const first = await put('sample_tank', 'T1')
    expect(first.status).toBe(201)
    repo.upsert.mockResolvedValue({ created: false })
    expect((await put('sample_tank', 'T1')).status).toBe(200)
    const [ctx, input] = repo.upsert.mock.calls[0]
    expect(ctx).toMatchObject({ appId: APP, htxCode: 'TC', actor: `app:${APP}` })
    expect(input).toEqual({ kind: 'sample_tank', code: 'T1', name: 'Bể 1', attributes: { capacity_l: 500 } })
  })

  it('an htx_code in the body never reaches the repository', async () => {
    await put('sample_tank', 'T1', { name_vi: 'x', htx_code: 'LB', attributes: {} })
    expect(repo.upsert.mock.calls[0][0].htxCode).toBe('TC')
    expect(repo.upsert.mock.calls[0][1]).not.toHaveProperty('htx_code')
  })

  it.each(['plot', 'batch', 'sample_pump'])('kind %s is not the app\'s: 403 KIND_NOT_OWNED, nothing written', async (kind) => {
    const res = await put(kind, 'P1')
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('KIND_NOT_OWNED')
    expect(repo.upsert).not.toHaveBeenCalled()
  })

  it.each([['a/b'], ['a+b'], ['#'], ['x'.repeat(41)], [''], ['-lead'], ['a b']])('code %j is 400', async (code) => {
    const res = await put('sample_tank', code)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("'code'")
    expect(repo.upsert).not.toHaveBeenCalled()
  })

  it('a code of 40 characters is accepted', async () => {
    expect((await put('sample_tank', 'a'.repeat(40))).status).toBe(201)
  })

  it('attributes over 4 KB are 400, exactly 4 KB is accepted', async () => {
    const overhead = Buffer.byteLength(JSON.stringify({ n: '' }))
    expect((await put('sample_tank', 'T1', { name_vi: 'x', attributes: { n: 'x'.repeat(4096 - overhead + 1) } })).status).toBe(400)
    expect(repo.upsert).not.toHaveBeenCalled()
    expect((await put('sample_tank', 'T1', { name_vi: 'x', attributes: { n: 'x'.repeat(4096 - overhead) } })).status).toBe(201)
  })

  it.each([
    ['name_vi missing', { attributes: {} }, 'name_vi'],
    ['name_vi empty', { name_vi: '' }, 'name_vi'],
    ['name_vi of 81 chars', { name_vi: 'x'.repeat(81) }, 'name_vi'],
    ['attributes an array', { name_vi: 'x', attributes: [1] }, 'attributes'],
  ])('%s is 400 and names the field', async (_n, body, field) => {
    const res = await put('sample_tank', 'T1', body)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(`'${field}'`)
  })

  it.each(['id', 'type', 'name', '@context'])('an attribute called %s is 400 and the message names the key', async (key) => {
    const res = await put('sample_tank', 'T1', { name_vi: 'x', attributes: { [key]: 1 } })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(`'${key}'`)
    expect(repo.upsert).not.toHaveBeenCalled()
  })

  it('the 1,001st active asset is 409 ASSET_LIMIT', async () => {
    repo.upsert.mockRejectedValue(new ConflictError('ASSET_LIMIT', 'Tối đa 1000 thực thể đang hoạt động'))
    const res = await put('sample_tank', 'T1')
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('ASSET_LIMIT')
    expect(repo.upsert.mock.calls[0][2]).toBe(1000)
  })

  it('an app that declares no telemetry is 403 SERVICE_NOT_DECLARED', async () => {
    mockFindManifest.mockResolvedValue({ id: APP, requires: { services: ['audit'] } })
    const res = await put('sample_tank', 'T1')
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('SERVICE_NOT_DECLARED')
  })

  it('without the gateway secret nothing is looked up', async () => {
    const res = await put('sample_tank', 'T1', undefined, { 'x-dxos-gateway': 'wrong', 'x-dxos-htx': 'TC' })
    expect(res.status).toBe(403)
    expect(repo.findOwnedKind).not.toHaveBeenCalled()
  })
})

describe('DELETE /assets/{kind}/{code}', () => {
  it('204 and calls deactivate with the htx of the context; there is no delete', async () => {
    const res = await del('sample_tank', 'T1')
    expect(res.status).toBe(204)
    expect(repo.deactivate).toHaveBeenCalledWith(expect.objectContaining({ appId: APP, htxCode: 'TC' }), 'sample_tank', 'T1')
  })

  it('the real repository has no statement that deletes or drops anything', () => {
    const source = readFileSync(join(__dirname, '../../../infrastructure/db/apps/PrismaAppAssetRepository.ts'), 'utf8')
    expect(source).not.toMatch(/\b(DELETE\s+FROM|TRUNCATE|DROP\s+(TABLE|VIEW|SCHEMA))\b/i)
  })

  it('an unknown asset is 404', async () => {
    repo.deactivate.mockResolvedValue(false)
    expect((await del('sample_tank', 'T9')).status).toBe(404)
  })

  it('a kind of another owner is 403 KIND_NOT_OWNED', async () => {
    const res = await del('plot', 'P1')
    expect(res.status).toBe(403)
    expect(repo.deactivate).not.toHaveBeenCalled()
  })

  it('a bad code is 400', async () => {
    expect((await del('sample_tank', 'a/b')).status).toBe(400)
  })
})

describe('GET /assets', () => {
  it('lists with the htx of the context only and maps the rows', async () => {
    const registeredAt = new Date('2026-11-30T01:00:00.000Z')
    repo.list.mockResolvedValue([{ kind: 'sample_tank', code: 'T1', name: 'Bể 1', attributes: { a: 1 }, active: true, registeredAt }])
    const res = await list('?kind=sample_tank')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      assets: [{ kind: 'sample_tank', code: 'T1', name_vi: 'Bể 1', attributes: { a: 1 }, active: true, registered_at: '2026-11-30T01:00:00.000Z' }],
    })
    expect(repo.list).toHaveBeenCalledTimes(1)
    const [ctx, kind] = repo.list.mock.calls[0]
    expect(ctx.htxCode).toBe('TC')
    expect(kind).toBe('sample_tank')
  })

  it('a query htx_code is ignored: the repository never sees another htx', async () => {
    await list('?htx_code=LB')
    expect(repo.list.mock.calls[0][0].htxCode).toBe('TC')
    expect(JSON.stringify(repo.list.mock.calls[0])).not.toContain('LB')
  })

  it('a malformed kind filter is 400', async () => {
    expect((await list('?kind=Tank')).status).toBe(400)
  })

  it.each(['plot', 'sample_pump'])('the kind filter %s is not the app\'s: 403 KIND_NOT_OWNED, nothing listed', async (kind) => {
    const res = await list(`?kind=${kind}`)
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('KIND_NOT_OWNED')
    expect(repo.list).not.toHaveBeenCalled()
  })
})

describe('GET /assets/{kind}/{code}/readings', () => {
  const at = new Date('2026-11-30T02:00:00.000Z')

  it('returns the readings, newest first as the repository gives them', async () => {
    repo.readings.mockResolvedValue([{ sensor: 'level', ts: at, value: 12.5 }])
    const res = await readings('?sensor=level')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ readings: [{ sensor: 'level', ts: '2026-11-30T02:00:00.000Z', value: 12.5 }] })
    expect(repo.readings.mock.calls[0][0].htxCode).toBe('TC')
  })

  it('limit above 1000 is clamped to 1000', async () => {
    await readings('?limit=5000')
    expect(repo.readings.mock.calls[0][1].limit).toBe(1000)
  })

  it('limit defaults to 1000 and a small limit is kept', async () => {
    await readings()
    await readings('?limit=25')
    expect(repo.readings.mock.calls.map((c) => c[1].limit)).toEqual([1000, 25])
  })

  it.each(['?limit=0', '?limit=-3', '?limit=abc'])('limit %s is 400', async (q) => {
    expect((await readings(q)).status).toBe(400)
  })

  it('a sensor the kind does not declare is 400', async () => {
    const res = await readings('?sensor=ph')
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("'sensor'")
    expect(repo.readings).not.toHaveBeenCalled()
  })

  it('from and to are passed on as dates, a bad one is 400', async () => {
    await readings('?from=2026-11-01T00:00:00Z&to=2026-11-30T00:00:00Z')
    expect(repo.readings.mock.calls[0][1].from).toEqual(new Date('2026-11-01T00:00:00Z'))
    expect(repo.readings.mock.calls[0][1].to).toEqual(new Date('2026-11-30T00:00:00Z'))
    expect((await readings('?from=yesterday')).status).toBe(400)
  })

  it.each(['2026/11/30', '2026-11-30T00:00:00', '2026-11-30', '1700000000', 'Nov 30 2026'])('from=%s is not ISO 8601 with a zone: 400 naming the field', async (value) => {
    const res = await readings(`?from=${encodeURIComponent(value)}`)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("'from'")
    expect(repo.readings).not.toHaveBeenCalled()
  })

  it('an offset is accepted as the zone', async () => {
    await readings(`?to=${encodeURIComponent('2026-11-30T07:00:00+07:00')}`)
    expect(repo.readings.mock.calls[0][1].to).toEqual(new Date('2026-11-30T00:00:00Z'))
  })

  it('a kind of another owner is 403 KIND_NOT_OWNED', async () => {
    const res = await readings('', 'plot', 'P1')
    expect(res.status).toBe(403)
    expect(repo.readings).not.toHaveBeenCalled()
  })
})

describe('GET /ngsi-ld/entities', () => {
  const at = new Date('2026-11-30T02:00:00.000Z')
  const row = (over = {}) => ({
    kind: 'sample_tank', code: 'T1', name: 'Bể 1', attributes: { capacity_l: 500 }, ngsiType: 'Tank',
    latest: [{ sensor: 'level', ts: at, value: 12.5 }], ...over,
  })

  it('maps assets to normalized entities', async () => {
    repo.entities.mockResolvedValue([row()])
    const res = await entities('?type=Tank')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'urn:ngsi-ld:Tank:TC:T1',
        type: 'Tank',
        name: { type: 'Property', value: 'Bể 1' },
        capacityL: { type: 'Property', value: 500 },
        level: { type: 'Property', value: 12.5, observedAt: '2026-11-30T02:00:00.000Z' },
        '@context': 'https://uri.etsi.org/ngsi-ld/v1/ngsi-ld-core-context.jsonld',
      },
    ])
    expect(repo.entities.mock.calls[0][0].htxCode).toBe('TC')
  })

  it('without ngsi_type the type is the kind with a capital first letter', async () => {
    repo.entities.mockResolvedValue([row({ ngsiType: null })])
    const [entity] = await (await entities()).json()
    expect(entity.id).toBe('urn:ngsi-ld:Sample_tank:TC:T1')
    expect(entity.type).toBe('Sample_tank')
  })

  it('the type filter keeps only that type, by the effective type', async () => {
    repo.entities.mockResolvedValue([row(), row({ code: 'T2', ngsiType: null })])
    expect((await (await entities('?type=Tank')).json()).map((e: { id: string }) => e.id)).toEqual(['urn:ngsi-ld:Tank:TC:T1'])
    expect((await (await entities('?type=Sample_tank')).json()).map((e: { id: string }) => e.id)).toEqual(['urn:ngsi-ld:Sample_tank:TC:T2'])
    expect(await (await entities('?type=Pump')).json()).toEqual([])
  })

  it('an attribute cannot overwrite id, type, name or @context (rows written before the API refused them)', async () => {
    repo.entities.mockResolvedValue([row({ attributes: { id: 'evil', type: 'Evil', name: 'Evil', '@context': 'x', ok: 1 } })])
    const [entity] = await (await entities()).json()
    expect(entity.id).toBe('urn:ngsi-ld:Tank:TC:T1')
    expect(entity.type).toBe('Tank')
    expect(entity.name).toEqual({ type: 'Property', value: 'Bể 1' })
    expect(entity['@context']).toBe('https://uri.etsi.org/ngsi-ld/v1/ngsi-ld-core-context.jsonld')
    expect(entity.ok).toEqual({ type: 'Property', value: 1 })
  })

  it('sensor and attribute names are camelCase, like the other NGSI-LD output', async () => {
    repo.entities.mockResolvedValue([row({ attributes: { max_depth_cm: 3 }, latest: [{ sensor: 'water_temp', ts: at, value: 21 }] })])
    const [entity] = await (await entities()).json()
    expect(entity.maxDepthCm).toEqual({ type: 'Property', value: 3 })
    expect(entity.waterTemp).toEqual({ type: 'Property', value: 21, observedAt: '2026-11-30T02:00:00.000Z' })
    expect(entity).not.toHaveProperty('water_temp')
  })

  it('a sensor with no reading yet is left out', async () => {
    repo.entities.mockResolvedValue([row({ latest: [] })])
    const [entity] = await (await entities()).json()
    expect(entity).not.toHaveProperty('level')
  })

  it('a malformed type is 400', async () => {
    expect((await entities('?type=tank%20x')).status).toBe(400)
  })
})

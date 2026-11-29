/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@/domain/errors'
import { requireAppCaller, type AppCallerDeps } from '@/lib/api/internal-app-auth'

const SECRET = 'top-secret'
const prevSecret = process.env.DXOS_INTERNAL_GATEWAY_SECRET

function makeDeps(overrides: Partial<AppCallerDeps> = {}): AppCallerDeps {
  return {
    findApp: jest.fn(async () => ({ manifest: { id: 'db-app', requires: { core: '>=1.27.0', services: ['audit'] } } })),
    isEnabledFor: jest.fn(async () => true),
    verifyUser: jest.fn(async () => ({ sub: 'u-1', azp: 'nextjs-web', htxCode: 'TC', roles: ['manager'] })),
    findHtx: jest.fn(async () => ({ id: 'htx-tc', name: 'TC' })),
    ...overrides,
  }
}

function request(headers: Record<string, string> = {}): Request {
  return new Request('http://web/api/internal/app-core/db-app/audit/events', {
    method: 'POST',
    headers: { 'x-dxos-gateway': SECRET, ...headers },
  })
}

describe('requireAppCaller', () => {
  beforeEach(() => {
    process.env.DXOS_INTERNAL_GATEWAY_SECRET = SECRET
  })
  afterEach(() => {
    if (prevSecret === undefined) delete process.env.DXOS_INTERNAL_GATEWAY_SECRET
    else process.env.DXOS_INTERNAL_GATEWAY_SECRET = prevSecret
  })

  test.each([
    ['missing', {}],
    ['wrong', { 'x-dxos-gateway': 'nope' }],
  ])('%s x-dxos-gateway is refused before anything is looked up', async (_name, headers) => {
    const deps = makeDeps()
    const req = new Request('http://web/x', { method: 'POST', headers: { 'x-dxos-htx': 'TC', ...headers } })
    await expect(requireAppCaller(req, 'db-app', 'audit', deps)).rejects.toThrow(new ForbiddenError('INTERNAL_GATEWAY_REQUIRED'))
    expect(deps.findApp).not.toHaveBeenCalled()
  })

  test('an app that is not installed is not found', async () => {
    const deps = makeDeps({ findApp: jest.fn(async () => null) })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'ghost', 'audit', deps)).rejects.toBeInstanceOf(NotFoundError)
  })

  test('a valid user token gives user mode with the htx of the token', async () => {
    const deps = makeDeps()
    const ctx = await requireAppCaller(request({ authorization: 'Bearer tok' }), 'db-app', 'audit', deps)
    expect(ctx).toMatchObject({ appId: 'db-app', mode: 'user', htxCode: 'TC', htxProfileId: 'htx-tc', actor: 'user:u-1' })
    expect(deps.verifyUser).toHaveBeenCalledWith('tok')
    expect(deps.isEnabledFor).toHaveBeenCalledWith('db-app', 'TC')
  })

  test('x-dxos-htx equal to the token htx is accepted', async () => {
    const ctx = await requireAppCaller(request({ authorization: 'Bearer tok', 'x-dxos-htx': 'TC' }), 'db-app', 'audit', makeDeps())
    expect(ctx.htxCode).toBe('TC')
  })

  test('x-dxos-htx that differs from the token htx is HTX_MISMATCH', async () => {
    const deps = makeDeps()
    await expect(requireAppCaller(request({ authorization: 'Bearer tok', 'x-dxos-htx': 'LB' }), 'db-app', 'audit', deps))
      .rejects.toThrow(new ForbiddenError('HTX_MISMATCH'))
    expect(deps.isEnabledFor).not.toHaveBeenCalled()
  })

  test.each([new ForbiddenError('Service tokens are not accepted here'), new UnauthorizedError('Invalid user client binding')])(
    'a bearer the verifier refuses is 401 and never falls back to app mode (%s)',
    async (failure) => {
      const deps = makeDeps({ verifyUser: jest.fn(async () => { throw failure }) })
      await expect(requireAppCaller(request({ authorization: 'Bearer svc', 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps))
        .rejects.toBeInstanceOf(UnauthorizedError)
      expect(deps.isEnabledFor).not.toHaveBeenCalled()
    },
  )

  test('a malformed authorization header is not treated as no bearer', async () => {
    const deps = makeDeps()
    await expect(requireAppCaller(request({ authorization: 'Basic abc', 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps))
      .rejects.toBeInstanceOf(UnauthorizedError)
    expect(deps.verifyUser).not.toHaveBeenCalled()
  })

  test('no bearer and x-dxos-htx gives app mode', async () => {
    const deps = makeDeps()
    const ctx = await requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps)
    expect(ctx).toMatchObject({ appId: 'db-app', mode: 'app', htxCode: 'TC', htxProfileId: 'htx-tc', actor: 'app:db-app' })
    expect(deps.verifyUser).not.toHaveBeenCalled()
  })

  test.each([['absent', {}], ['malformed', { 'x-dxos-htx': 'tc!' }], ['lower case', { 'x-dxos-htx': 'tc' }]])(
    'no bearer and %s x-dxos-htx is HTX_REQUIRED (400)',
    async (_name, headers) => {
      const err = await requireAppCaller(request(headers), 'db-app', 'audit', makeDeps()).catch((e) => e)
      expect(err).toBeInstanceOf(ValidationError)
      expect(err.code).toBe('HTX_REQUIRED')
    },
  )

  test('an htx that does not exist is refused', async () => {
    const deps = makeDeps({ findHtx: jest.fn(async () => null) })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'ZZ' }), 'db-app', 'audit', deps)).rejects.toBeInstanceOf(ForbiddenError)
  })

  test('an app that is not enabled for the htx is APP_NOT_ENABLED', async () => {
    const deps = makeDeps({ isEnabledFor: jest.fn(async () => false) })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps))
      .rejects.toThrow(new ForbiddenError('APP_NOT_ENABLED'))
  })

  test.each(['files', 'notify'] as const)('service %s that is not declared is SERVICE_NOT_DECLARED', async (service) => {
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', service, makeDeps()))
      .rejects.toThrow(new ForbiddenError('SERVICE_NOT_DECLARED'))
  })

  test('telemetry is granted by telemetry.asset_types without requires.services', async () => {
    const manifest = { id: 'db-app', requires: { core: '>=1.27.0' }, telemetry: { asset_types: [{ kind: 'sample_tank' }] } }
    const deps = makeDeps({ findApp: jest.fn(async () => ({ manifest })) })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', 'telemetry', deps)).resolves.toMatchObject({ mode: 'app' })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps))
      .rejects.toThrow(new ForbiddenError('SERVICE_NOT_DECLARED'))
  })

  test('a manifest with no requires block declares nothing', async () => {
    const deps = makeDeps({ findApp: jest.fn(async () => ({ manifest: {} })) })
    await expect(requireAppCaller(request({ 'x-dxos-htx': 'TC' }), 'db-app', 'audit', deps))
      .rejects.toThrow(new ForbiddenError('SERVICE_NOT_DECLARED'))
  })
})

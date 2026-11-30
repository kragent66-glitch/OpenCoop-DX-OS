// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { NotFoundError, ValidationError, DomainError, PolicyBlockedError, PolicyCheckUnavailableError } from '@/domain/errors'
import { logger } from '@/lib/logger'

jest.mock('next/server', () => ({
  NextResponse: {
    json: jest.fn((body: unknown, init?: ResponseInit) => {
      return {
        status: init?.status ?? 200,
        json: async () => body,
      } as unknown as NextResponse
    }),
  },
}))

function createMockRequest(): Request {
  return { url: 'http://localhost' } as Request
}

describe('withErrorHandler', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('maps NotFoundError to 404 with NOT_FOUND code', async () => {
    const handler = withErrorHandler(async () => {
      throw new NotFoundError('Item not found')
    })

    const response = await handler(createMockRequest(), {})
    expect((response as { status: number }).status).toBe(404)

    const data = await (response as { json: () => Promise<unknown> }).json()
    const err = data as { error: { code: string; message: string } }
    expect(err.error.code).toBe('NOT_FOUND')
    expect(err.error.message).toBe('Item not found')
  })

  it('maps ValidationError to 400 with VALIDATION_ERROR code', async () => {
    const handler = withErrorHandler(async () => {
      throw new ValidationError('Invalid input')
    })

    const response = await handler(createMockRequest(), {})
    expect((response as { status: number }).status).toBe(400)

    const data = await (response as { json: () => Promise<unknown> }).json()
    const err = data as { error: { code: string; message: string } }
    expect(err.error.code).toBe('VALIDATION_ERROR')
  })

  it('maps generic DomainError to 422 with DOMAIN_ERROR code', async () => {
    const handler = withErrorHandler(async () => {
      throw new DomainError('Some domain issue')
    })

    const response = await handler(createMockRequest(), {})
    expect((response as { status: number }).status).toBe(422)

    const data = await (response as { json: () => Promise<unknown> }).json()
    const err = data as { error: { code: string; message: string } }
    expect(err.error.code).toBe('DOMAIN_ERROR')
  })

  it('maps generic Error to 500 with INTERNAL_ERROR code', async () => {
    jest.spyOn(logger, 'error').mockImplementation(() => {})

    const handler = withErrorHandler(async () => {
      throw new Error('Kaboom')
    })

    const response = await handler(createMockRequest(), {})
    expect((response as { status: number }).status).toBe(500)

    const data = await (response as { json: () => Promise<unknown> }).json()
    const err = data as { error: { code: string; message: string } }
    expect(err.error.code).toBe('INTERNAL_ERROR')
  })

  it('passes through successful responses unchanged', async () => {
    const successResponse = {
      status: 200,
      json: async () => ({ data: 'ok' }),
    } as unknown as NextResponse

    const handler = withErrorHandler(async () => successResponse)
    const response = await handler(createMockRequest(), {})
    expect(response).toBe(successResponse)
  })

  it('forwards context parameter to the wrapped handler', async () => {
    const ctx = { params: { id: '42' } }
    let receivedContext: unknown

    const handler = withErrorHandler(async (_req: Request, context: unknown) => {
      receivedContext = context
      return NextResponse.json({ ok: true })
    })

    await handler(createMockRequest(), ctx)
    expect(receivedContext).toBe(ctx)
  })

  it('maps PolicyBlockedError to 400 POLICY_BLOCKED with its reasons', async () => {
    const reasons = [{ rule: 'bounds' as const, reason_vi: 'Quá ngưỡng.' }]
    const res = await withErrorHandler(async () => {
      throw new PolicyBlockedError(reasons)
    })(createMockRequest(), undefined)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: 'POLICY_BLOCKED', message: 'Quá ngưỡng.', reasons } })
  })

  it('maps PolicyCheckUnavailableError to 503 POLICY_CHECK_UNAVAILABLE', async () => {
    const res = await withErrorHandler(async () => {
      throw new PolicyCheckUnavailableError()
    })(createMockRequest(), undefined)
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('POLICY_CHECK_UNAVAILABLE')
  })
})

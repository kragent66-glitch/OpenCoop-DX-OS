// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render } from '@testing-library/react'
import '@testing-library/jest-dom'
import { NotFoundError } from '@/domain/errors'
import { loadPublicPageData } from '@/app/q/[lot_code]/public-page-data'
import QrTracePage from '@/app/q/[lot_code]/page'

const execute = jest.fn()
jest.mock('@/application/useCases/get-lot-trace-data-usecase', () => ({
  GetLotTraceDataUseCase: jest.fn(() => ({ execute: (...args: unknown[]) => execute(...args) })),
}))
jest.mock('@/infrastructure/db/repositories/prisma-lot-trace-repository', () => ({ PrismaLotTraceRepository: jest.fn() }))
jest.mock('@/infrastructure/db/repositories/prisma-lot-verification-repository', () => ({ PrismaLotVerificationRepository: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({ prisma: { lot: { findUnique: jest.fn().mockResolvedValue(null) } } }))
jest.mock('@/infrastructure/db/processing/batch-roasting', () => ({ loadBatchRoasting: jest.fn() }))
jest.mock('@/application/care/entry-link', () => ({ careEntryLink: jest.fn() }))
jest.mock('@/application/lot/lot-ai-verification', () => ({ LotAiVerification: jest.fn(() => ({ execute: async () => [] })) }))
jest.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }))
jest.mock('@/components/features/qr/PublicTrace', () => ({ PublicTrace: () => <p>public trace</p> }))

const trace = (status: string) => ({ lot_code: 'TC-1', commodity: 'Chè', status, batches: [], certificates: [], parcels: [], journal_summaries: [] })

async function pageHtml(code: string) {
  const { container } = render(await (QrTracePage as any)({ params: Promise.resolve({ lot_code: code }), searchParams: Promise.resolve({}) }))
  return container.innerHTML
}

describe('public trace page publishes QR-exported lots only', () => {
  test.each(['DRAFT', 'READY'])('%s lot is not found', async (status) => {
    execute.mockResolvedValue(trace(status))
    expect(await loadPublicPageData('TC-1')).toBeNull()
  })

  test('DRAFT/READY page is identical to the unknown-code page', async () => {
    execute.mockRejectedValue(new NotFoundError('no lot'))
    const unknown = await pageHtml('TC-9')
    for (const status of ['DRAFT', 'READY']) {
      execute.mockResolvedValue(trace(status))
      expect(await pageHtml('TC-1')).toBe(unknown)
    }
  })

  test('QR_EXPORTED lot is returned', async () => {
    execute.mockResolvedValue(trace('QR_EXPORTED'))
    const data = await loadPublicPageData('TC-1')
    expect(data?.trace.lot_code).toBe('TC-1')
  })
})

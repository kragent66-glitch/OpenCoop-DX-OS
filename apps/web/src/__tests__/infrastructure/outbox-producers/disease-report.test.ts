/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PrismaDiseaseReportRepository } from '@/infrastructure/db/farm/PrismaDiseaseReportRepository'
import { emitEvent } from '@/infrastructure/db/outbox/emit-event'

jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn().mockResolvedValue(1) }))
jest.mock('@/infrastructure/db/prisma.client', () => {
  const tx = {
    diseaseReport: {
      create: jest.fn(async () => ({
        id: 'r1', parcel_id: 'p1', household_id: 'h1', ai_disease_name: 'Bo tri', ai_confidence: 0.9, photo_url: 'k', created_at: new Date(),
        household: { htx_profile_id: 'htx-1' },
      })),
    },
  }
  return { prisma: { tx, $transaction: jest.fn(async (run: (t: typeof tx) => unknown) => run(tx)) } }
})

it('emits tea.disease_report.created in the transaction of the report, for the household cooperative, with no photo or coordinates', async () => {
  const { prisma } = jest.requireMock('@/infrastructure/db/prisma.client') as { prisma: { tx: unknown } }
  await new PrismaDiseaseReportRepository().save({
    parcel_id: 'p1', household_id: 'h1', detected_by_id: 'u1', detection_date: new Date(), photo_url: 'k', photo_minio_key: 'k',
    ai_disease_name: 'Bo tri', ai_confidence: 0.9,
  } as never)
  expect(emitEvent).toHaveBeenCalledTimes(1)
  const [tx, event] = (emitEvent as jest.Mock).mock.calls[0]
  expect(tx).toBe(prisma.tx)
  expect(event).toEqual({
    topic: 'tea.disease_report.created',
    htxProfileId: 'htx-1',
    subject: 'r1',
    payload: { report_id: 'r1', parcel_id: 'p1', household_id: 'h1', ai_disease_name: 'Bo tri' },
  })
})

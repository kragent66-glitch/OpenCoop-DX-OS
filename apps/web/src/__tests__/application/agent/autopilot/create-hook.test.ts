/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

jest.mock('@/application/appbuilder/install-check', () => ({ assertInstallable: jest.fn(async () => undefined), assertRemovable: jest.fn() }))

import { CreateProposalUseCase, type CreateProposalInput } from '@/application/agent/CreateProposalUseCase'
import { disabledConfig, type AutopilotConfig } from '@/domain/agent/autopilot'
import { canonicalJson, evidenceDigest, sha256Hex } from '@/domain/agent/evidence'

const rows = [{ table: 'journal_entries', id: 'entry-1', sha256: 'hash-1' }]
const evidence = { rows, sha256: evidenceDigest(rows) }
const loaders = { journal_entries: jest.fn(async () => ({ id: 'entry-1' })), parcel_crop_cycles: jest.fn(async () => ({})) }
const NOW = new Date('2026-11-27T05:00:00.000Z')

// notification.internal is the one built-in kind that is low risk and auto (spec §4.3); journal.reject is medium.
const notice: CreateProposalInput = {
  htxCode: 'TC',
  agent: 'field-watch',
  kind: 'notification.internal',
  payload: { template: 'sensor_silent', slots: { parcel_code: 'P-01', sensor: 'soil_moisture', hours: 12 }, subjects: ['entry-1'] },
  reasonVi: 'Cảm biến im lặng',
  evidence,
  origin: 'agent',
  now: NOW,
}
const reject: CreateProposalInput = {
  ...notice,
  agent: 'journal-review',
  kind: 'journal.reject',
  payload: { entry_id: 'entry-1', decision: 'REQUEST_CHANGES', reason_code: 'WITHDRAWAL_PERIOD', reason_vi: 'Thiếu số ngày cách ly chuẩn 7 ngày' },
  reasonVi: 'Thiếu ngày cách ly',
}
const approve: CreateProposalInput = { ...reject, kind: 'miniapp.install', payload: { app_id: 'tea-shop' }, reasonVi: 'Sạch' }

function build(config: AutopilotConfig | Error | null) {
  const repo = { create: jest.fn().mockResolvedValue({ id: 'prop-1' }), createdSince: jest.fn().mockResolvedValue(false) }
  const autopilot = config === null ? undefined : { get: jest.fn(async () => { if (config instanceof Error) throw config; return config }) }
  return { repo, useCase: new CreateProposalUseCase(repo, loaders, autopilot) }
}
const on = (unlockedKinds: string[] = []): AutopilotConfig => ({ ...disabledConfig('TC'), enabled: true, enabledBy: 'm1', unlockedKinds })
const created = (repo: { create: jest.Mock }) => repo.create.mock.calls[0][0]

describe('CreateProposalUseCase autonomous mode hook', () => {
  test('mode off: shadow is recorded for a low kind only, and there is no window', async () => {
    const { repo, useCase } = build(disabledConfig('TC'))
    await useCase.execute(notice)
    expect(created(repo)).toMatchObject({ shadowAuto: true, runAt: null })
    const medium = build(disabledConfig('TC'))
    await medium.useCase.execute(reject)
    expect(created(medium.repo)).toMatchObject({ shadowAuto: false, runAt: null })
    const unlockable = build(disabledConfig('TC'))
    await unlockable.useCase.execute(approve)
    expect(created(unlockable.repo)).toMatchObject({ shadowAuto: false, runAt: null })
  })

  test('no autopilot dependency: shadow only', async () => {
    const { repo, useCase } = build(null)
    await useCase.execute(notice)
    expect(created(repo)).toMatchObject({ shadowAuto: true })
    expect(created(repo).runAt ?? null).toBeNull()
  })

  test('mode on: a low kind is due at once (window 0)', async () => {
    const { repo, useCase } = build(on())
    await useCase.execute(notice)
    expect(created(repo).runAt).toEqual(NOW)
  })

  test('mode on: a medium kind or an unlockable kind gets no window, even when listed as unlocked', async () => {
    const medium = build(on(['journal.reject']))
    await medium.useCase.execute(reject)
    expect(created(medium.repo)).toMatchObject({ shadowAuto: false, runAt: null })

    const opened = build(on(['miniapp.install']))
    await opened.useCase.execute(approve)
    expect(created(opened.repo)).toMatchObject({ shadowAuto: false, runAt: null })
  })

  test('mode on: a user proposal never gets a window and has no shadow', async () => {
    const { repo, useCase } = build(on(['journal.approve']))
    await useCase.execute({ ...approve, kind: 'journal.approve', payload: { entry_ids: ['entry-1'] }, origin: 'user', requestedBy: 'u1' })
    expect(created(repo)).toMatchObject({ shadowAuto: false, runAt: null })
  })

  test('mode on: a settings change is medium risk, so it never gets a window (test 31)', async () => {
    const values = { thresholds: { dry_soil_pct: 35 } }
    const settingsRows = [{ table: 'agent_settings', id: 'field-watch', sha256: sha256Hex(canonicalJson(values)), values }]
    const settings = { ...reject, agent: 'improvement' as const, kind: 'agent.settings.update', reasonVi: 'x', evidence: { rows: settingsRows, sha256: evidenceDigest(settingsRows) } }
    const withLoader = { ...loaders, agent_settings: jest.fn(async () => ({})) }
    for (const dry_soil_pct of [40, 30]) {
      const run = build(on())
      await new CreateProposalUseCase(run.repo, withLoader, { get: async () => on() }).execute({
        ...settings,
        payload: { agent: 'field-watch', thresholds: { dry_soil_pct } },
      })
      expect(run.repo.create.mock.calls[0][0]).toMatchObject({ shadowAuto: false, runAt: null })
    }
  })

  test('a failed read of the mode leaves the proposal for a person and still creates it', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const { repo, useCase } = build(new Error('db down'))
    await expect(useCase.execute(notice)).resolves.toEqual({ id: 'prop-1' })
    expect(created(repo)).toMatchObject({ runAt: null })
  })
})

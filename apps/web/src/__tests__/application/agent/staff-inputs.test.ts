/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { StaffInputsUseCase } from '@/application/agent/staff/StaffInputsUseCase'
import type { Proposal } from '@/domain/agent/proposal'

const noCare = { careTaskCandidates: async () => [] }
const noPeople = { list: async () => [] }
const noCounts = { openCountByAssignee: async () => new Map<string, number>() }
const now = new Date('2026-11-26T23:00:00Z') // 27 Nov 06:00 in Vietnam

function proposal(id: string, kind: string, payload: Record<string, unknown>, over: Partial<Proposal> = {}): Proposal {
  return {
    id, htxCode: 'TC', runId: null, agent: 'a', kind, payload, reasonVi: 'x', evidence: { rows: [], sha256: 'x' }, confidence: null,
    risk: 'low', status: 'executed', origin: 'agent', requestedBy: null, dedupeKey: id, createdAt: new Date('2026-11-26T01:00:00Z'),
    expiresAt: new Date('2099-12-31T00:00:00Z'), decidedBy: null, decidedByName: null, decidedAt: new Date('2026-11-26T22:00:00Z'),
    decisionChannel: null, decisionNote: null, editedPayload: null, executedAt: new Date('2026-11-26T22:00:00Z'), result: null, ...over,
  }
}

describe('StaffInputsUseCase (C4)', () => {
  it('lists the executed sources of the last 24 hours with their parcels, the roster and today attendance', async () => {
    const list = jest.fn(async () => [
      proposal('h1', 'harvest.approve', { parcel_id: 'parcel-2' }),
      proposal('d1', 'disease.inspection', { parcel_codes: ['P-TC-003', 'P-TC-009'] }),
      proposal('n1', 'notification.households', { template: 'dry_soil', slots: { parcel_codes: ['P-TC-004'] } }),
      proposal('n2', 'notification.households', { template: 'weather_warning', slots: { parcel_codes: ['P-TC-005'] } }),
      proposal('old', 'harvest.approve', { parcel_id: 'parcel-2' }, { executedAt: new Date('2026-11-25T01:00:00Z'), decidedAt: new Date('2026-11-25T01:00:00Z') }),
      proposal('j1', 'journal.approve', { entry_ids: ['e'] }),
    ])
    const staff = {
      activeRoster: jest.fn(async () => [{ staffRef: 'E1', name: 'Lan', department: 'Kỹ thuật', active: true }]),
      attendance: jest.fn(async () => 5),
    }
    const parcelsOf = jest.fn(async () => [
      { id: 'parcel-2', code: 'P-TC-002' },
      { id: 'parcel-3', code: 'P-TC-003' },
      { id: 'parcel-4', code: 'P-TC-004' },
    ])

    const result = await new StaffInputsUseCase({ list } as never, staff, parcelsOf, noCare, noPeople, noCounts).execute('TC', now)

    expect(list).toHaveBeenCalledWith('TC', expect.objectContaining({ statuses: ['executed'] }))
    expect(parcelsOf).toHaveBeenCalledWith('TC', ['parcel-2'], ['P-TC-003', 'P-TC-009', 'P-TC-004'])
    expect(staff.attendance).toHaveBeenCalledWith('TC', '2026-11-27')
    expect(result.proposals).toEqual([
      { id: 'h1', kind: 'harvest.approve', template: null, parcels: [{ id: 'parcel-2', code: 'P-TC-002' }] },
      { id: 'd1', kind: 'disease.inspection', template: null, parcels: [{ id: 'parcel-3', code: 'P-TC-003' }] },
      { id: 'n1', kind: 'notification.households', template: 'dry_soil', parcels: [{ id: 'parcel-4', code: 'P-TC-004' }] },
    ])
    expect(result.roster).toEqual([{ staff_ref: 'E1', name: 'Lan', department: 'Kỹ thuật', active: true }])
    expect(result.attendance).toEqual({ day: '2026-11-27', present: 5 })
  })

  it('answers null attendance, an empty roster and no parcel lookup when nothing was reported', async () => {
    const parcelsOf = jest.fn()
    const result = await new StaffInputsUseCase({ list: jest.fn(async () => []) } as never, { activeRoster: async () => [], attendance: async () => null }, parcelsOf, noCare, noPeople, noCounts).execute('TC', now)
    expect(result).toEqual({ proposals: [], roster: [], attendance: null, care: [], assignees: [] })
    expect(parcelsOf).not.toHaveBeenCalled()
  })

  it('keeps the old keys byte-identical when care and assignees are added', async () => {
    const staff = { activeRoster: async () => [{ staffRef: 'E1', name: 'Lan', department: 'Kỹ thuật', active: true }], attendance: async () => 5 }
    const run = (c: unknown, p: unknown) => new StaffInputsUseCase({ list: async () => [proposal('h1', 'harvest.approve', { parcel_id: 'parcel-2' })] } as never, staff, async () => [{ id: 'parcel-2', code: 'P-TC-002' }], c as never, p as never, noCounts)
    const plain = await run(noCare, noPeople).execute('TC', now)
    const full = await run({ careTaskCandidates: async () => [{ sessionId: 's', reason: null, channel: 'zalo', assignedTo: null, handedOffAt: now, staffReplied: false, topicVi: 'x' }] }, { list: async () => [{ kind: 'roster', ref: 'E1', name: 'Lan', department: null }] }).execute('TC', now)
    const old = ({ proposals, roster, attendance }: typeof plain) => JSON.stringify({ proposals, roster, attendance })
    expect(old(full)).toBe(old(plain))
    expect(old(plain)).toBe('{"proposals":[{"id":"h1","kind":"harvest.approve","template":null,"parcels":[{"id":"parcel-2","code":"P-TC-002"}]}],"roster":[{"staff_ref":"E1","name":"Lan","department":"Kỹ thuật","active":true}],"attendance":{"day":"2026-11-27","present":5}}')
  })

  it('maps care sessions without ids or text, and merges assignees with their open task counts', async () => {
    const care = [{ sessionId: 's1', reason: 'complaint', channel: 'zalo', assignedTo: 'kc-1', handedOffAt: new Date('2026-11-26T20:00:00Z'), staffReplied: true, topicVi: 'Giá chè' }]
    const people = [
      { kind: 'user', ref: 'user:kc-1', name: 'An', role: 'officer' },
      { kind: 'roster', ref: 'E1', name: 'Lan', department: 'Kỹ thuật' },
      { kind: 'roster', ref: 'E2', name: 'Mai', department: null },
    ]
    const counts = new Map([['user:kc-1', 2], ['roster:E1', 1]])
    const uc = new StaffInputsUseCase({ list: async () => [] } as never, { activeRoster: async () => [], attendance: async () => null }, async () => [], { careTaskCandidates: async () => care } as never, { list: async () => people } as never, { openCountByAssignee: async () => counts })
    const r = await uc.execute('TC', now)
    expect(r.care).toEqual([{ session_id: 's1', reason: 'complaint', channel: 'zalo', assigned_to: 'user:kc-1', handed_off_at: '2026-11-26T20:00:00.000Z', staff_replied: true, topic_vi: 'Giá chè' }])
    expect(r.assignees).toEqual([
      { kind: 'user', ref: 'user:kc-1', name: 'An', role: 'officer', open_tasks: 2 },
      { kind: 'roster', ref: 'E1', name: 'Lan', department: 'Kỹ thuật', open_tasks: 1 },
      { kind: 'roster', ref: 'E2', name: 'Mai', department: null, open_tasks: 0 },
    ])
  })
})

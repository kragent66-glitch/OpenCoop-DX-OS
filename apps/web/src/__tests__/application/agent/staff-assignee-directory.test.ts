/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { StaffAssigneeDirectory } from '@/application/agent/staff/StaffAssigneeDirectory'
import { PolicyCheckUnavailableError } from '@/domain/errors'
import { formatAssigneeRef, parseAssigneeRef } from '@/domain/agent/staff-assignee'

const member = (id: string, name: string, is_active = true) => ({ id, full_name: name, is_active })
const roster = { activeRoster: jest.fn(async () => [{ staffRef: 'E1', name: 'Minh', department: 'Kỹ thuật', active: true }]) }

describe('assignee refs', () => {
  it('round-trips both forms', () => {
    expect(parseAssigneeRef('user:abc')).toEqual({ kind: 'user', ref: 'abc' })
    expect(parseAssigneeRef('E1')).toEqual({ kind: 'roster', ref: 'E1' })
    expect(formatAssigneeRef('user', 'abc')).toBe('user:abc')
    expect(formatAssigneeRef('roster', 'E1')).toBe('E1')
  })
})

describe('StaffAssigneeDirectory', () => {
  it('lists active officers and managers, then the roster, and caches per cooperative and role for 5 minutes', async () => {
    const auth = { listUsersByRole: jest.fn(async (role: string) => (role === 'manager' ? [member('m1', 'Giám đốc')] : [member('o1', 'Lan'), member('o2', 'Khoá', false), member('m1', 'Giám đốc')])) }
    let now = 0
    const cache = new Map()
    const dir = new StaffAssigneeDirectory(auth as never, roster as never, () => now, cache)
    const list = await dir.list('TC')
    expect(list).toEqual([
      { kind: 'user', ref: 'user:m1', name: 'Giám đốc', role: 'manager' },
      { kind: 'user', ref: 'user:o1', name: 'Lan', role: 'officer' },
      { kind: 'roster', ref: 'E1', name: 'Minh', department: 'Kỹ thuật' },
    ])
    await dir.list('TC')
    expect(auth.listUsersByRole).toHaveBeenCalledTimes(2)
    await dir.list('OTHER')
    expect(auth.listUsersByRole).toHaveBeenCalledWith('officer', 'OTHER')
    expect(auth.listUsersByRole).toHaveBeenCalledTimes(4)
    now = 5 * 60_000
    await dir.list('TC')
    expect(auth.listUsersByRole).toHaveBeenCalledTimes(6)
  })

  it('answers the roster only when Keycloak fails, and does not cache the failure', async () => {
    const auth = { listUsersByRole: jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([member('o1', 'Lan')]) }
    const dir = new StaffAssigneeDirectory(auth as never, roster as never, () => 0, new Map())
    expect(await dir.list('TC')).toEqual([{ kind: 'roster', ref: 'E1', name: 'Minh', department: 'Kỹ thuật' }])
    expect((await dir.list('TC')).map((a) => a.ref)).toContain('user:o1')
  })

  it('usersStrict throws PolicyCheckUnavailableError instead of answering an empty list', async () => {
    const auth = { listUsersByRole: jest.fn().mockRejectedValue(new Error('down')) }
    const dir = new StaffAssigneeDirectory(auth as never, roster as never, () => 0, new Map())
    await expect(dir.usersStrict('TC')).rejects.toBeInstanceOf(PolicyCheckUnavailableError)
  })
})

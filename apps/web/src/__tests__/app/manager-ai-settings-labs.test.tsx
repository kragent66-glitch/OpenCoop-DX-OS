// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen } from '@testing-library/react'
import ManagerAiSettingsPage from '@/app/manager/ai/settings/page'
import OfficerAiSettingsPage from '@/app/officer/ai/settings/page'

const authMock = jest.fn()
jest.mock('@/auth', () => ({ auth: () => authMock() }))
jest.mock('next/navigation', () => ({ redirect: jest.fn() }))
jest.mock('@/components/features/agent/AgentSettingsPanel', () => ({ AgentSettingsPanel: () => <div>settings-panel</div> }))
jest.mock('@/components/features/agent/AutopilotSection', () => ({ AutopilotSection: () => <div>autopilot-section</div> }))
jest.mock('@/components/features/agent/CrossCheckThresholds', () => ({ CrossCheckThresholdsSection: () => <div>cross-check-section</div> }))
jest.mock('@/components/features/care/CareSwitch', () => ({ CareSwitch: () => <div>care-switch</div> }))

const previous = process.env.DXOS_LABS
afterEach(() => {
  if (previous === undefined) delete process.env.DXOS_LABS
  else process.env.DXOS_LABS = previous
})

// Phase 3: the autopilot section is out of labs, so it shows whether DXOS_LABS is on or off.
describe('AI settings pages', () => {
  test.each([
    ['without', undefined],
    ['with', '1'],
  ])('the manager page shows the autopilot section %s DXOS_LABS', async (_name, labs) => {
    authMock.mockResolvedValue({ user: { role: 'manager' }, authTime: 0 })
    if (labs === undefined) delete process.env.DXOS_LABS
    else process.env.DXOS_LABS = labs
    render(await ManagerAiSettingsPage())
    expect(screen.getByText('care-switch')).toBeInTheDocument()
    expect(screen.getByText('settings-panel')).toBeInTheDocument()
    expect(screen.getByText('cross-check-section')).toBeInTheDocument()
    expect(screen.getByText('autopilot-section')).toBeInTheDocument()
  })

  test('the officer page shows the autopilot section without DXOS_LABS, so an officer can stop the mode', async () => {
    authMock.mockResolvedValue({ user: { role: 'officer' } })
    delete process.env.DXOS_LABS
    render(await OfficerAiSettingsPage())
    expect(screen.getByText('autopilot-section')).toBeInTheDocument()
  })
})

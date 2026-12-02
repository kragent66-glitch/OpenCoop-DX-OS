/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CONFIGURABLE_AGENTS } from '@/domain/agent/settings'
import { KNOWN_AGENTS } from '@/domain/agent/proposal'

describe('the Telegram assistant (A7) as a configurable agent', () => {
  it('is configurable with its own provider row, after the agents of M2 to M5 (A9 comes after A10, M7; then A12, M13, A11, M11, and customer care A13, v2.5)', () => {
    expect(CONFIGURABLE_AGENTS).toEqual(['journal-review', 'digest', 'bulletin', 'assistant', 'improvement', 'daily-campaign', 'app-builder', 'strategy', 'customer_care'])
  })

  it('is a known agent for runs and proposals', () => {
    expect(KNOWN_AGENTS).toContain('assistant')
  })
})

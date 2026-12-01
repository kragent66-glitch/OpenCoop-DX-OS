/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { KNOWN_AGENTS } from '@/domain/agent/proposal'

// Every Python agent that records a run under its AGENT_NAME must be accepted by POST /api/internal/agent/runs,
// or the web answers 400 and the agent never answers (A13 shipped without its name once).
const agentsDir = path.resolve(__dirname, '../../../../../../platform/agent/dxos_agent/agents')

function runAgentNames(): string[] {
  return readdirSync(agentsDir)
    .filter((file) => file.endsWith('.py'))
    .map((file) => readFileSync(path.join(agentsDir, file), 'utf8'))
    .filter((source) => /start_run\(\s*agent=AGENT_NAME/.test(source))
    .map((source) => /^AGENT_NAME = "([^"]+)"/m.exec(source)?.[1] ?? '')
}

describe('agents that record runs', () => {
  it('finds the Python agents that record runs, customer care (A13) among them', () => {
    expect(runAgentNames()).toEqual(expect.arrayContaining(['journal-review', 'assistant', 'customer_care']))
  })

  it.each(runAgentNames())('%s is a known agent for runs', (name) => {
    expect(KNOWN_AGENTS).toContain(name)
  })
})

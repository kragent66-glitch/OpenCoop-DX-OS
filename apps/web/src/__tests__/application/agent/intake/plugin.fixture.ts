// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { AppActionCatalog, type AgentAppRecord } from '@/application/agent/app-actions/AppActionCatalog'

export const FEED_KIND = 'app.shrimp-farm.record_feeding'

/** A plugin action as a shrimp cooperative installs it: a text, an enum, a bounded number and an optional note. */
export const shrimpApp: AgentAppRecord = {
  appId: 'shrimp-farm',
  htxCodes: ['ST'],
  agent: {
    checks_path: '/agent/checks',
    actions: [
      {
        name: 'record_feeding',
        title_vi: 'Ghi cho ăn',
        risk: 'medium',
        approver_roles: ['manager'],
        origins: ['agent', 'user'],
        starters: ['farmer', 'officer'],
        path: '/agent/actions/record-feeding',
        preview_vi: 'Ao {pond_code}: {amount_kg} kg {feed_type}',
        guardrails: { bounds: { amount_kg: { max: 200, reason_vi: 'Lượng cho ăn tối đa 200 kg một lần.' } }, checks: ['pond_active'] },
        intake: { examples_vi: ['cho ao A1 ăn 12 kg'], fields: { amount_kg: { description_vi: 'Số kg thức ăn' } } },
        payload: {
          type: 'object',
          required: ['pond_code', 'feed_type', 'amount_kg'],
          additionalProperties: false,
          properties: {
            pond_code: { type: 'string', maxLength: 20 },
            feed_type: { type: 'string', enum: ['pellet', 'powder'] },
            amount_kg: { type: 'number', minimum: 0 },
            feed_bags: { type: 'integer', maximum: 500 },
            aerated: { type: 'boolean' },
            note: { type: 'string', maxLength: 100 },
          },
        },
      },
    ],
  },
}

export interface FeedingOptions {
  /** `aerated` becomes a required boolean. */
  requireAerated?: boolean
  money?: boolean
  /** `pond_code` needs at least this many characters. */
  pondMinLength?: number
  /** `amount_kg` has no bound and no schema limit, so the step has no range at all. */
  unbounded?: boolean
  /** The action takes a photo as evidence. */
  photo?: 'optional' | 'required'
}

export async function feedingDefinition(options: FeedingOptions = {}) {
  const base = shrimpApp.agent.actions[0]
  const payload = JSON.parse(JSON.stringify(base.payload)) as { required: string[]; properties: Record<string, Record<string, unknown>> }
  if (options.requireAerated) payload.required.push('aerated')
  if (options.pondMinLength) payload.properties.pond_code.minLength = options.pondMinLength
  if (options.unbounded) delete payload.properties.amount_kg.minimum
  const action = {
    ...base,
    payload,
    ...(options.money && { money: true }),
    ...(options.photo && { photo: options.photo }),
    ...(options.unbounded && { guardrails: { checks: [] } }),
  }
  const app = { ...shrimpApp, agent: { ...shrimpApp.agent, actions: [action] } }
  const catalog = new AppActionCatalog({ listAgentApps: async () => [app], expireOrphaned: async () => 0 }, jest.fn(), 0)
  await catalog.ensure()
  const definition = catalog.find(FEED_KIND, 'ST')
  if (!definition) throw new Error('fixture action missing')
  return definition
}

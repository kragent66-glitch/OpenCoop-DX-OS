/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { claimPayload } from '@/application/telegram/assistant/AssistantRequests'
import { parseAssistantIntent } from '@/application/telegram/assistant/intent'
import type { AssistantRequestRow } from '@/domain/telegram/ports/AssistantRequestRepository'
import { FEED_KIND, feedingDefinition } from './plugin.fixture'

const row = (role: AssistantRequestRow['role']) =>
  ({ id: `r-${role}`, htxCode: 'ST', telegramUserId: '42', chatId: '42', userId: 'u', role, text: 'cho ao A1 an 12 kg', status: 'claimed', createdAt: new Date(), runId: null }) as AssistantRequestRow

describe('A7 claim payload with plugin actions', () => {
  it('lists the action a sender may start, with typed args and fenced intake', async () => {
    const definition = await feedingDefinition()
    const body = claimPayload([row('farmer')], [], [], '2026-12-01', { name: 'HTX Tôm', packs: [] }, [definition])
    expect(body.requests[0].actions).toEqual([
      {
        name: FEED_KIND,
        title_vi: 'Ghi cho ăn',
        args: [
          { name: 'pond_code', type: 'string', required: true },
          { name: 'feed_type', type: 'enum', enum: ['pellet', 'powder'], required: true },
          { name: 'amount_kg', type: 'number', description_vi: 'Số kg thức ăn', required: true },
          { name: 'feed_bags', type: 'integer', required: false },
          { name: 'aerated', type: 'boolean', required: false },
          { name: 'note', type: 'string', required: false },
        ],
        intake: { trust: 'plugin', examples_vi: ['cho ao A1 ăn 12 kg'] },
      },
    ])
  })

  it('is filtered per request by the sender role', async () => {
    const definition = await feedingDefinition()
    const body = claimPayload([row('farmer'), row('manager')], [], [], '2026-12-01', { name: 'HTX Tôm', packs: [] }, [definition])
    expect(body.requests.map((r) => r.actions.map((a) => a.name))).toEqual([[FEED_KIND], []])
  })

  it('skips an action that does not accept user drafts', async () => {
    const definition = await feedingDefinition()
    const agentOnly = { ...definition, origins: ['agent'] as const }
    const body = claimPayload([row('farmer')], [], [], '2026-12-01', { name: 'x', packs: [] }, [agentOnly])
    expect(body.requests[0].actions).toEqual([])
  })

  it('caps the plugin text: 5 examples of 120 characters, descriptions of 120', async () => {
    const definition = await feedingDefinition()
    const long = { ...definition, intake: { examplesVi: Array.from({ length: 7 }, () => 'a'.repeat(200)), fields: { amount_kg: { descriptionVi: 'd'.repeat(300) } } } }
    const [entry] = claimPayload([row('farmer')], [], [], '2026-12-01', { name: 'x', packs: [] }, [long]).requests[0].actions as any[]
    expect(entry.intake.examples_vi).toHaveLength(5)
    expect(entry.intake.examples_vi.every((e: string) => e.length === 120)).toBe(true)
    expect(entry.args.find((a: { name: string }) => a.name === 'amount_kg')?.description_vi).toHaveLength(120)
  })

  it('sends the values of a numeric enum too', async () => {
    const definition = await feedingDefinition()
    const numeric = { ...definition, payloadFields: { ...definition.payloadFields, feed_bags: { type: 'integer' as const, required: false, enum: [1, 2, 5], schema: definition.payloadFields!.feed_bags.schema } } }
    const [entry] = claimPayload([row('farmer')], [], [], '2026-12-01', { name: 'x', packs: [] }, [numeric]).requests[0].actions as any[]
    expect(entry.args.find((a: { name: string }) => a.name === 'feed_bags')).toMatchObject({ type: 'enum', enum: [1, 2, 5] })
  })

  it('keeps the existing lists untouched when there are no plugin actions', () => {
    const body = claimPayload([row('farmer')], [], [], '2026-12-01', { name: 'x', packs: [] })
    expect(body.requests[0].actions).toEqual([])
  })
})

describe('parseAssistantIntent for plugin names', () => {
  it('accepts an app.<id>.<action> name of up to 80 characters', () => {
    const name = `app.${'a'.repeat(40)}.${'b'.repeat(35)}`
    expect(name).toHaveLength(80)
    expect(parseAssistantIntent({ type: 'action', name, args: { amount_kg: 12 } })).toEqual({ type: 'action', name, args: { amount_kg: 12 } })
    expect(parseAssistantIntent({ type: 'action', name: `${name}c`, args: {} })).toEqual({ type: 'unknown' })
  })
})

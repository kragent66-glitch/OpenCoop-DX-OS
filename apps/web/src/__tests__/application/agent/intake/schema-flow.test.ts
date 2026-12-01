/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { PHOTO_FIELD, buildSchemaSteps, validateExtractedArgs } from '@/application/agent/intake/schema-flow'
import { feedingDefinition } from './plugin.fixture'

describe('buildSchemaSteps', () => {
  it('maps each property to a step in declaration order', async () => {
    const steps = buildSchemaSteps(await feedingDefinition())
    expect(steps.map((s) => [s.field, s.kind, s.required])).toEqual([
      ['pond_code', 'text', true],
      ['feed_type', 'choice', true],
      ['amount_kg', 'number', true],
      ['feed_bags', 'integer', false],
      ['aerated', 'boolean', false],
      ['note', 'text', false],
    ])
  })

  it('an enum is a choice with its values, a text keeps its maxLength', async () => {
    const steps = buildSchemaSteps(await feedingDefinition())
    expect(steps.find((s) => s.field === 'feed_type')?.choices).toEqual(['pellet', 'powder'])
    expect(steps.find((s) => s.field === 'pond_code')?.maxLength).toBe(20)
  })

  it('combines the schema limits with the plugin bounds and carries the reason', async () => {
    const steps = buildSchemaSteps(await feedingDefinition())
    expect(steps.find((s) => s.field === 'amount_kg')).toMatchObject({ min: 0, max: 200, boundsReasonVi: 'Lượng cho ăn tối đa 200 kg một lần.' })
    expect(steps.find((s) => s.field === 'feed_bags')).toMatchObject({ max: 500 })
    expect(steps.find((s) => s.field === 'feed_bags')?.boundsReasonVi).toBeUndefined()
  })

  it('carries minLength into a text step and the bound itself next to the combined limits', async () => {
    const definition = await feedingDefinition({ pondMinLength: 3 })
    const steps = buildSchemaSteps(definition)
    expect(steps.find((s) => s.field === 'pond_code')).toMatchObject({ minLength: 3, maxLength: 20 })
    expect(steps.find((s) => s.field === 'amount_kg')?.bound).toEqual({ max: 200 })
  })

  it('a bound tighter than the schema wins, a looser one does not widen it', async () => {
    const definition = await feedingDefinition()
    const tight = { ...definition, guardrails: { ...definition.guardrails!, bounds: { feed_bags: { max: 100, reasonVi: 'x' } } } }
    expect(buildSchemaSteps(tight).find((s) => s.field === 'feed_bags')?.max).toBe(100)
    const loose = { ...definition, guardrails: { ...definition.guardrails!, bounds: { feed_bags: { max: 900, reasonVi: 'x' } } } }
    expect(buildSchemaSteps(loose).find((s) => s.field === 'feed_bags')?.max).toBe(500)
  })
})

describe('the photo step', () => {
  it('is absent when the action takes no photo', async () => {
    expect(buildSchemaSteps(await feedingDefinition()).some((s) => s.kind === 'photo')).toBe(false)
  })

  it('is absent for photo: optional (an attached photo is kept without a question)', async () => {
    expect(buildSchemaSteps(await feedingDefinition({ photo: 'optional' })).some((s) => s.kind === 'photo')).toBe(false)
  })

  it('comes last and required for photo: required', async () => {
    expect(buildSchemaSteps(await feedingDefinition({ photo: 'required' })).at(-1)).toEqual({ field: PHOTO_FIELD, kind: 'photo', required: true })
  })

  it('is never an argument A7 may fill', async () => {
    const { payload, dropped } = validateExtractedArgs(await feedingDefinition({ photo: 'required' }), { [PHOTO_FIELD]: 'intake/ST/x.jpg' })
    expect(payload).toEqual({})
    expect(dropped).toEqual([PHOTO_FIELD])
  })
})

describe('validateExtractedArgs', () => {
  it('keeps valid values and drops a wrong type, an enum miss, an out-of-bounds value and an unknown key', async () => {
    const definition = await feedingDefinition()
    const { payload, dropped } = validateExtractedArgs(definition, {
      pond_code: 'A1',
      amount_kg: 'nhiều',
      feed_type: 'fish',
      feed_bags: 900,
      aerated: true,
      colour: 'red',
    })
    expect(payload).toEqual({ pond_code: 'A1', aerated: true })
    expect(dropped.sort()).toEqual(['amount_kg', 'colour', 'feed_bags', 'feed_type'])
  })

  it('a value over a plugin bound is dropped so the step asks and shows the reason', async () => {
    const { payload, dropped } = validateExtractedArgs(await feedingDefinition(), { amount_kg: 250 })
    expect(payload).toEqual({})
    expect(dropped).toEqual(['amount_kg'])
  })

  it('an empty answer keeps nothing', async () => {
    expect(validateExtractedArgs(await feedingDefinition(), {})).toEqual({ payload: {}, dropped: [] })
  })
})

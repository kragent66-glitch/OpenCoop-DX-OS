// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ActionDefinition } from '../action-catalog'

/** The field of the photo step: a `__` name, so it is never a payload field and A7 cannot fill it. */
export const PHOTO_FIELD = '__photo'

/** The `active_step` of a flow that waits at its confirmation card; the engines and the assistant prompt share it. */
export const CARD_STEP = '__card__'

/** One question of the chat flow of a plugin action, derived from its payload schema (spec §4.5, step 4). */
export interface SchemaStep {
  field: string
  kind: 'choice' | 'boolean' | 'integer' | 'number' | 'text' | 'photo'
  required: boolean
  choices?: (string | number)[]
  min?: number
  max?: number
  maxLength?: number
  minLength?: number
  /** The plugin's own limits for the field, apart from the schema's; `boundsReasonVi` explains a value outside them. */
  bound?: { min?: number; max?: number }
  /** The plugin's reason when `guardrails.bounds` names this field; shown when a typed number is outside. */
  boundsReasonVi?: string
}

type Field = NonNullable<ActionDefinition['payloadFields']>[string]

/** The tighter of the schema limit and the plugin bound. */
const tighter = (fn: 'min' | 'max', schema: number | undefined, bound: number | undefined): number | undefined =>
  schema === undefined ? bound : bound === undefined ? schema : Math[fn](schema, bound)

function stepOf(definition: ActionDefinition, name: string, field: Field): SchemaStep {
  const base = { field: name, required: field.required }
  if (field.enum && field.type !== 'boolean') return { ...base, kind: 'choice', choices: field.enum as (string | number)[] }
  if (field.type === 'boolean') return { ...base, kind: 'boolean' }
  if (field.type === 'string') {
    return {
      ...base,
      kind: 'text',
      ...(field.maxLength !== undefined && { maxLength: field.maxLength }),
      ...(field.minLength !== undefined && { minLength: field.minLength }),
    }
  }
  const bound = definition.guardrails?.bounds[name]
  const min = tighter('max', field.minimum, bound?.min)
  const max = tighter('min', field.maximum, bound?.max)
  return {
    ...base,
    kind: field.type,
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    ...(bound && { boundsReasonVi: bound.reasonVi, bound: { ...(bound.min !== undefined && { min: bound.min }), ...(bound.max !== undefined && { max: bound.max }) } }),
  }
}

/** The steps of a plugin action in the order of its payload properties, then the photo when the action requires one. Pure. */
export function buildSchemaSteps(definition: ActionDefinition): SchemaStep[] {
  const steps = Object.entries(definition.payloadFields ?? {}).map(([name, field]) => stepOf(definition, name, field))
  // Only a required photo is asked; an optional one is kept when it came with the sentence and never asked for.
  if (definition.photo === 'required') steps.push({ field: PHOTO_FIELD, kind: 'photo', required: definition.photo === 'required' })
  return steps
}

/**
 * Keeps the values A7 extracted that the payload schema accepts and that sit inside the plugin bounds; everything else
 * (an unknown key, a wrong type, an enum miss, a value past a bound) is dropped so the step asks for it. Pure.
 */
export function validateExtractedArgs(
  definition: ActionDefinition,
  args: Record<string, unknown>
): { payload: Record<string, unknown>; dropped: string[] } {
  const fields = definition.payloadFields ?? {}
  const bounds = definition.guardrails?.bounds ?? {}
  const payload: Record<string, unknown> = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(args)) {
    const field = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined
    const bound = bounds[key]
    const outside =
      typeof value === 'number' && bound !== undefined && ((bound.min !== undefined && value < bound.min) || (bound.max !== undefined && value > bound.max))
    if (!field || outside || !field.schema.safeParse(value).success) dropped.push(key)
    else payload[key] = value
  }
  return { payload, dropped }
}

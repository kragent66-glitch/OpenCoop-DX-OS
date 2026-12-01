/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { ACTION_CATALOG, getAction } from '@/application/agent/action-catalog'
import { autoEligibility, shadowEligibility, windowFor } from '@/application/agent/autopilot/eligibility'
import { evidenceDigest } from '@/domain/agent/evidence'
import type { Evidence } from '@/domain/agent/proposal'

const emptyEvidence: Evidence = { rows: [], sha256: evidenceDigest([]) }
const normal = { unlockedKinds: [] as string[] }

function settingsEvidence(thresholds: Record<string, number>): Evidence {
  const rows = [{ table: 'agent_settings', id: 'field-watch', sha256: 'h', values: { thresholds } }]
  return { rows, sha256: evidenceDigest(rows) }
}

// The plan row the strategy plans route always attaches to strategy.adopt: without it the warnings cannot be read (test 37).
function cleanPlanEvidence(): Evidence {
  const rows = [{ table: 'strategy_plans', id: 'plan-1', sha256: 'h', values: { warnings: [] } }]
  return { rows, sha256: evidenceDigest(rows) }
}
const evidenceFor = (kind: string) => (kind === 'strategy.adopt' ? cleanPlanEvidence() : emptyEvidence)

// Phase 3: only low-risk kinds run on their own. A test of a rule that sits behind that gate lifts the risk to low.
function check(
  kind: string,
  payload: Record<string, unknown> = {},
  config = normal,
  origin: 'agent' | 'user' = 'agent',
  evidence = emptyEvidence,
  lowered = false
) {
  const definition = getAction(kind)!
  return autoEligibility({ origin, payload, evidence }, lowered ? { ...definition, risk: 'low' as const } : definition, config)
}

describe('autoEligibility defence in depth (G3)', () => {
  const plain = { ...getAction('notification.internal')!, autonomy: 'auto' as const }
  const proposal = { origin: 'agent' as const, payload: {}, evidence: emptyEvidence }
  it('refuses a foodSafety kind even when it declares autonomy auto', () => {
    expect(autoEligibility(proposal, { ...plain, foodSafety: true }, normal)).toEqual({ eligible: false, reason: 'food_safety' })
  })
  it('refuses a money kind even when it declares autonomy auto', () => {
    expect(autoEligibility(proposal, { ...plain, money: true }, normal)).toEqual({ eligible: false, reason: 'money' })
  })
  it('refuses a medium or high kind and allows a low one with window 0', () => {
    expect(autoEligibility(proposal, { ...plain, risk: 'medium' }, normal)).toEqual({ eligible: false, reason: 'not_low' })
    expect(autoEligibility(proposal, { ...plain, risk: 'high' }, normal)).toEqual({ eligible: false, reason: 'not_low' })
    expect(autoEligibility(proposal, plain, normal)).toEqual({ eligible: true, reason: 'ok' })
    expect(windowFor(plain)).toBe(0)
  })
  it('never opens an unlockable kind, even when it is listed as unlocked', () => {
    const unlockable = { ...plain, autonomy: 'unlockable' as const }
    expect(autoEligibility(proposal, unlockable, { unlockedKinds: [unlockable.kind] }).eligible).toBe(false)
    expect(autoEligibility(proposal, unlockable, normal).eligible).toBe(false)
  })
  it('refuses a stored require_human verdict and allows allow-only or NULL policies', () => {
    const policy = (outcome: 'allow' | 'require_human') => ({ verdicts: [{ rule: 'money' as const, outcome, reason_vi: 'x' }], evaluated_at: 'e', digest: 'd' })
    expect(autoEligibility({ ...proposal, policy: policy('require_human') }, plain, normal)).toEqual({ eligible: false, reason: 'require_human' })
    expect(autoEligibility({ ...proposal, policy: policy('allow') }, plain, normal).eligible).toBe(true)
    expect(autoEligibility({ ...proposal, policy: null }, plain, normal).eligible).toBe(true)
  })
})

describe('autoEligibility', () => {
  test('the catalogue holds exactly the known kinds (test 19)', () => {
    expect(Object.keys(ACTION_CATALOG).sort()).toEqual([
      'agent.settings.update',
      'app.spec.approve',
      'bulletin.publish',
      'disease.inspection',
      'harvest.approve',
      'improvement.adopt',
      'journal.approve',
      'journal.reject',
      'miniapp.install',
      'miniapp.remove',
      'notification.households',
      'notification.internal',
      'staff.task.create',
      'strategy.adopt',
    ])
  })

  test('food safety and money kinds are never autonomous', () => {
    expect(getAction('harvest.approve')!.autonomy).toBe('never')
    expect(getAction('journal.approve')!.autonomy).toBe('never')
  })

  test('no kind touches the mode, the limits, roles, keys, budgets, data policy or the audit (tests 19, H2, H3, H4)', () => {
    const dir = path.join(__dirname, '../../../../application/agent/actions')
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.action.ts'))) {
      const source = readFileSync(path.join(dir, file), 'utf8')
      expect(`${file}: ${/autopilot|audit\.(record_event|events)|role-mappings|assignRole|setRole/i.test(source)}`).toBe(`${file}: false`)
    }
    for (const definition of Object.values(ACTION_CATALOG)) {
      expect(definition.execute.toString()).not.toMatch(/autopilot/i)
      // H3 and H4: no disease report review, no delete.
      // `miniapp.remove` (M13) only queues the store's DISABLE request, which keeps the app's data; it is unlockable, never auto.
      if (definition.kind !== 'miniapp.remove') expect(definition.kind).not.toMatch(/delete|remove|report/)
      expect(definition.kind).not.toMatch(/^(role|key|budget|policy|catalog|autopilot)/)
    }
  })

  test.each([
    ['journal.reject', false],
    ['notification.internal', true],
    ['notification.households', false],
    ['disease.inspection', false],
    ['bulletin.publish', false],
    ['staff.task.create', false],
    ['journal.approve', false],
    ['harvest.approve', false],
    ['improvement.adopt', false],
  ])('%s in normal config: eligible %s (test 18)', (kind, eligible) => {
    expect(check(kind).eligible).toBe(eligible)
  })

  test('agent.settings.update is medium risk, so it is never eligible now', () => {
    expect(check('agent.settings.update', { agent: 'field-watch', thresholds: { dry_soil_pct: 40 } })).toEqual({ eligible: false, reason: 'not_low' })
  })

  test('only a low, auto kind is eligible: never and unlockable kinds stay out even when listed as unlocked (test 18)', () => {
    for (const definition of Object.values(ACTION_CATALOG)) {
      const eligible = check(definition.kind, {}, { unlockedKinds: [definition.kind] }, 'agent', evidenceFor(definition.kind)).eligible
      expect(`${definition.kind}: ${eligible}`).toBe(`${definition.kind}: ${definition.risk === 'low' && definition.autonomy === 'auto'}`)
    }
  })

  test('a user proposal is never eligible, whatever the kind or unlock', () => {
    for (const definition of Object.values(ACTION_CATALOG)) {
      expect(check(definition.kind, {}, { unlockedKinds: [definition.kind] }, 'user').eligible).toBe(false)
    }
  })

  test('a kind a manager cannot decide is not eligible', () => {
    const officerOnly = { ...getAction('notification.internal')!, approverRoles: ['officer'] as const }
    expect(autoEligibility({ origin: 'agent', payload: {}, evidence: emptyEvidence }, officerOnly, normal).reason).toBe(
      'manager_cannot_decide'
    )
  })

  describe('agent.settings.update (test 31)', () => {
    const evidence = settingsEvidence({ dry_soil_pct: 35, heat_c: 35 })
    // The kind is medium now; the tightening rule is kept as defence in depth, so it is exercised at low risk.
    const update = (thresholds: Record<string, number>, agent = 'field-watch') =>
      check('agent.settings.update', { agent, thresholds }, normal, 'agent', evidence, true)

    test('tightening in either direction is eligible', () => {
      expect(update({ dry_soil_pct: 40 }).eligible).toBe(true) // higher is stricter
      expect(update({ heat_c: 30 }).eligible).toBe(true) // lower is stricter
      expect(update({ dry_soil_pct: 40, heat_c: 30 }).eligible).toBe(true)
    })

    test('a loosening change is never eligible, alone or mixed', () => {
      expect(update({ dry_soil_pct: 30 })).toEqual({ eligible: false, reason: 'loosens_setting' })
      expect(update({ heat_c: 40 }).eligible).toBe(false)
      expect(update({ dry_soil_pct: 40, heat_c: 40 }).eligible).toBe(false)
    })

    test('a value that is not in the evidence compares with the default', () => {
      // heavy_rain_mm defaults to 15; 10 is stricter, 20 is looser.
      expect(update({ heavy_rain_mm: 10 }).eligible).toBe(true)
      expect(update({ heavy_rain_mm: 20 }).eligible).toBe(false)
    })

    test('an unknown key or an unknown agent is not eligible', () => {
      expect(update({ unknown_key: 1 }).eligible).toBe(false)
      expect(update({ dry_soil_pct: 40 }, 'ghost').eligible).toBe(false)
    })

    test('a schedule-only change counts as tightening', () => {
      expect(check('agent.settings.update', { agent: 'digest', schedule: '19:00' }, normal, 'agent', emptyEvidence, true).eligible).toBe(true)
    })
  })

  describe('journal.approve', () => {
    test('is never eligible, even when opened', () => {
      expect(check('journal.approve', { entry_ids: ['e1'] }, { unlockedKinds: ['journal.approve'] })).toEqual({ eligible: false, reason: 'not_low' })
    })
  })
})

describe('shadowEligibility', () => {
  test('is true only for a low, auto agent kind', () => {
    expect(shadowEligibility({ origin: 'agent', payload: {}, evidence: emptyEvidence }, getAction('notification.internal')!)).toBe(true)
    expect(shadowEligibility({ origin: 'agent', payload: {}, evidence: emptyEvidence }, getAction('miniapp.install')!)).toBe(false)
    expect(shadowEligibility({ origin: 'agent', payload: {}, evidence: emptyEvidence }, getAction('journal.approve')!)).toBe(false)
    expect(shadowEligibility({ origin: 'agent', payload: {}, evidence: emptyEvidence }, getAction('improvement.adopt')!)).toBe(false)
    expect(shadowEligibility({ origin: 'user', payload: {}, evidence: emptyEvidence }, getAction('journal.reject')!)).toBe(false)
  })
})

describe('windowFor', () => {
  test('is 0 for every eligible proposal; the medium, high, money and strategy windows are gone', () => {
    expect(windowFor(getAction('notification.internal')!)).toBe(0)
    for (const definition of Object.values(ACTION_CATALOG)) {
      if (autoEligibility({ origin: 'agent', payload: {}, evidence: evidenceFor(definition.kind) }, definition, normal).eligible) {
        expect(windowFor(definition)).toBe(0)
      }
    }
  })
})

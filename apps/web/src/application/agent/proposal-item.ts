// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Proposal } from '@/domain/agent/proposal'
import type { Tenant } from '@/lib/api/tenant'
import { getAction, type ApproverRole } from './action-catalog'
import type { JournalSubject } from './actions/journal-labels'
import { journalEntryIds } from './journal-subjects'
import { isBatchEligible } from './policy'

/** One proposal as the inbox and the deep link read it: stored fields, the action's wording and the policy flags. */
export function proposalItem(p: Proposal, tenant: Tenant, labels: ReadonlyMap<string, JournalSubject>) {
  // sourceRef and dedupeKey carry the sender's chat id: the approver does not need them.
  const { sourceRef: _sourceRef, dedupeKey: _dedupeKey, ...visible } = p
  const def = getAction(p.kind, tenant.htxCode)
  const subjects = Array.from(new Set(journalEntryIds(p)))
    .map((id) => labels.get(id))
    .filter((subject): subject is JournalSubject => Boolean(subject))
  return {
    ...visible,
    titleVi: def?.titleVi ?? p.kind,
    preview: def ? def.preview(p.payload, labels, p.evidence) : [],
    canDecide: Boolean(def && def.approverRoles.includes(tenant.role as ApproverRole)),
    editableFields: def?.editableFields ?? [],
    subjects,
    policy: p.policy ?? null,
    batchEligible: def ? isBatchEligible(def, p) : false,
    foodSafety: def?.foodSafety === true,
    money: def?.money === true,
    requestedByName: p.requestedByName ?? null,
    requestedByRole: p.requestedByRole ?? null,
    replyChannel: p.replyChannel ?? null,
    runAt: p.runAt ? p.runAt.toISOString() : null,
  }
}

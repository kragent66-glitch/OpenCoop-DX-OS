// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ProposalRepository } from '@/domain/agent/ports/ProposalRepository'
import type { CareTaskCandidate } from '@/domain/agent/chat-session'
import type { ChatSessionRepository } from '@/domain/agent/ports/ChatSessionRepository'
import type { StaffTaskRepository } from '@/domain/agent/ports/StaffTaskRepository'
import type { StaffAssigneeDirectory } from './StaffAssigneeDirectory'
import { formatAssigneeRef, parseAssigneeRef } from '@/domain/agent/staff-assignee'
import type { StaffSyncRepository } from '@/domain/agent/ports/StaffSyncRepository'
import type { Proposal } from '@/domain/agent/proposal'
import { refsOf } from '../campaign/CampaignCandidatesUseCase'
import { vnDayOf } from '../campaign/vn-day'

const LIMIT = 500
const CARE_LIMIT = 20
const WINDOW_MS = 24 * 3_600_000
const SOURCE_KINDS = new Set(['harvest.approve', 'disease.inspection', 'notification.households'])
const SOURCE_TEMPLATES = new Set(['dry_soil', 'rain_after_spray'])

export interface StaffSource {
  id: string
  kind: string
  /** The message template of a `notification.households` source, else null. */
  template: string | null
  parcels: { id: string; code: string }[]
}

export interface StaffInputs {
  /** Executed proposals of the last 24 hours that A8 turns into tasks. */
  proposals: StaffSource[]
  roster: { staff_ref: string; name: string; department: string | null; active: boolean }[]
  /** The present count reported for today, or null when the staff app reported none. */
  attendance: { day: string; present: number } | null
  /** Handed-off chats that still need a task (contract C3); no customer text or ids. */
  care: {
    session_id: string
    reason: CareTaskCandidate['reason']
    channel: CareTaskCandidate['channel']
    assigned_to: string | null
    handed_off_at: string
    staff_replied: boolean
    topic_vi: string
  }[]
  /** Officers, managers and roster staff with their unfinished task counts. */
  assignees: (
    | { kind: 'user'; ref: string; name: string; role: 'officer' | 'manager'; open_tasks: number }
    | { kind: 'roster'; ref: string; name: string; department: string | null; open_tasks: number }
  )[]
}

/** What A8 reads before it proposes staff tasks (contract C4), scoped to one cooperative. */
export class StaffInputsUseCase {
  constructor(
    private readonly proposals: Pick<ProposalRepository, 'list'>,
    private readonly staff: Pick<StaffSyncRepository, 'activeRoster' | 'attendance'>,
    /** The parcels of this cooperative that match any of the ids or codes. */
    private readonly parcelsOf: (htxCode: string, ids: string[], codes: string[]) => Promise<{ id: string; code: string }[]>,
    private readonly sessions: Pick<ChatSessionRepository, 'careTaskCandidates'>,
    private readonly directory: Pick<StaffAssigneeDirectory, 'list'>,
    private readonly tasks: Pick<StaffTaskRepository, 'openCountByAssignee'>
  ) {}

  async execute(htxCode: string, now: Date = new Date()): Promise<StaffInputs> {
    const day = vnDayOf(now)
    const since = now.getTime() - WINDOW_MS
    const executed = await this.proposals.list(htxCode, { statuses: ['executed'], limit: LIMIT })
    const sources = executed.filter((p) => isSource(p) && (p.executedAt ?? p.decidedAt ?? p.createdAt).getTime() >= since)

    const refs = sources.map((proposal) => ({ proposal, ...refsOf(proposal) }))
    const ids = refs.flatMap((r) => r.parcelIds).filter(Boolean)
    const codes = refs.flatMap((r) => r.codes)
    const parcels = ids.length || codes.length ? await this.parcelsOf(htxCode, ids, codes) : []

    const present = await this.staff.attendance(htxCode, day)
    const [care, people, open] = await Promise.all([
      this.sessions.careTaskCandidates(htxCode, CARE_LIMIT),
      this.directory.list(htxCode),
      this.tasks.openCountByAssignee(htxCode),
    ])
    return {
      proposals: refs.map(({ proposal, parcelIds, codes: own }) => ({
        id: proposal.id,
        kind: proposal.kind,
        template: proposal.kind === 'notification.households' ? String(proposal.payload.template ?? '') : null,
        parcels: parcels.filter((p) => parcelIds.includes(p.id) || own.includes(p.code)),
      })),
      roster: (await this.staff.activeRoster(htxCode)).map((s) => ({ staff_ref: s.staffRef, name: s.name, department: s.department, active: true })),
      attendance: present === null ? null : { day, present },
      care: care.map((c) => ({
        session_id: c.sessionId, reason: c.reason, channel: c.channel, assigned_to: c.assignedTo ? formatAssigneeRef('user', c.assignedTo) : null,
        handed_off_at: c.handedOffAt.toISOString(), staff_replied: c.staffReplied, topic_vi: c.topicVi,
      })),
      assignees: people.map((a) => {
        // The count key is the column form: a user id bare, a staff_ref as is.
        const n = open.get(`${a.kind}:${parseAssigneeRef(a.ref).ref}`) ?? 0
        return a.kind === 'user'
          ? { kind: 'user' as const, ref: a.ref, name: a.name, role: a.role ?? 'officer', open_tasks: n }
          : { kind: 'roster' as const, ref: a.ref, name: a.name, department: a.department ?? null, open_tasks: n }
      }),
    }
  }
}

function isSource(proposal: Proposal): boolean {
  if (!SOURCE_KINDS.has(proposal.kind)) return false
  return proposal.kind !== 'notification.households' || SOURCE_TEMPLATES.has(String(proposal.payload.template))
}

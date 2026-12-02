// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { CampaignRepository } from '@/domain/agent/ports/CampaignRepository'
import type { ProposalRepository } from '@/domain/agent/ports/ProposalRepository'
import type { ImprovementRepository, ImprovementSettlement } from '@/domain/agent/ports/ImprovementRepository'
import type { DecisionChannel, Proposal, ProposalStatus } from '@/domain/agent/proposal'
import { DomainError, ForbiddenError, NotFoundError, PolicyCheckUnavailableError, ValidationError } from '@/domain/errors'
import type { Tenant } from '@/lib/api/tenant'
import { canSeeKind, ensureAppActions, getAction, type ActionDefinition, type ApproverRole, type ExecuteContext } from './action-catalog'
import type { EvidenceLoaders } from './actions/journal-evidence'
import { appActorCheck } from './app-actions/default-app-actions'
import type { ProposalReplyNotifier, ReplyOutcome } from './intake/ProposalReplyNotifier'
import { evaluateProposalPolicy, policyDigest, type PolicyDeps, type PolicyReason, type PolicyRule } from './policy'

const GENERIC_EXECUTION_FAILURE = 'Không thể thực hiện đề xuất. Vui lòng thử lại sau.'

export interface DecideProposalInput {
  proposalId: string
  tenant: Tenant
  userName: string
  decision: 'approve' | 'reject'
  note?: string
  editedPayload?: Record<string, unknown>
  channel: DecisionChannel
  now?: Date
}

export type DecideProposalOutcome =
  | { outcome: 'executed'; result: Record<string, unknown> }
  | { outcome: 'failed'; error: string }
  | { outcome: 'rejected' }
  | { outcome: 'stale'; reasonVi?: string }
  | { outcome: 'expired' }
  | { outcome: 'already_decided'; by: string | null; at: Date | null; status: ProposalStatus }
  | { outcome: 'policy_blocked'; reasons: PolicyReason[] }
  | { outcome: 'self_approval' }
  | { outcome: 'check_unavailable' }

export class DecideProposalUseCase {
  constructor(
    private readonly repo: Pick<
      ProposalRepository,
      'findById' | 'claim' | 'markRejected' | 'markStale' | 'markExpired' | 'markExecuted' | 'markFailed'
    >,
    private readonly loaders?: EvidenceLoaders,
    private readonly runExecute?: (
      definition: ActionDefinition<any>,
      payload: Record<string, unknown>,
      tenant: Tenant,
      /** Present only for a user draft: who asked for it (actor v2). */
      ctx?: ExecuteContext
    ) => Promise<Record<string, unknown>>,
    /** When an item of a draft campaign is decided, that campaign becomes partial (M7). */
    private readonly campaigns?: Pick<CampaignRepository, 'itemOfDraftCampaign' | 'setStatus'>,
    /** An improvement follows its proposal: adopted when executed, declined when rejected (M8). */
    private readonly improvements?: Pick<ImprovementRepository, 'settleProposal'>,
    /** The plugin check of the policy layer (3 s, fails closed). */
    private readonly check: PolicyDeps['check'] = appActorCheck,
    /** Tells the sender of a user draft how it ended; never called for an auto-run. */
    private readonly replies?: Pick<ProposalReplyNotifier, 'notify'>
  ) {}

  async execute(input: DecideProposalInput): Promise<DecideProposalOutcome> {
    const seen: { proposal?: Proposal; titleVi?: string } = {}
    const outcome = await this.decide(input, seen)
    await this.reply(input, outcome, seen)
    // A refused decision (the policy said no, nothing was decided) moves neither the campaign nor an improvement.
    if (!['already_decided', 'policy_blocked', 'self_approval', 'check_unavailable'].includes(outcome.outcome)) {
      await this.markCampaignPartial(input.tenant.htxCode, input.proposalId)
      await this.settleImprovement(input, outcome)
    }
    return outcome
  }

  /** Never changes the outcome: a failure here is logged, the decision already stands. */
  private async reply(input: DecideProposalInput, outcome: DecideProposalOutcome, seen: { proposal?: Proposal; titleVi?: string }): Promise<void> {
    const { proposal } = seen
    if (!this.replies || !proposal || proposal.origin !== 'user' || input.channel === 'autopilot') return
    const detail: Partial<Record<DecideProposalOutcome['outcome'], [ReplyOutcome, string]>> = {
      executed: ['executed', seen.titleVi ?? proposal.kind],
      rejected: ['rejected', input.note?.trim() ?? ''],
      failed: ['failed', outcome.outcome === 'failed' ? outcome.error : ''],
      stale: ['stale', outcome.outcome === 'stale' ? (outcome.reasonVi ?? 'dữ liệu đã thay đổi') : ''],
      expired: ['expired', ''],
    }
    const entry = detail[outcome.outcome]
    if (!entry) return
    try {
      await this.replies.notify(proposal, entry[0], entry[1])
    } catch (err) {
      console.error('[DecideProposal] could not tell the sender of proposal', proposal.id, err)
    }
  }

  /** Never changes the outcome: a failure here is logged, the decision already stands. */
  private async settleImprovement(input: DecideProposalInput, outcome: DecideProposalOutcome): Promise<void> {
    if (!this.improvements) return
    let settlement: ImprovementSettlement
    if (outcome.outcome === 'executed') {
      settlement = { status: 'adopted', decidedBy: input.tenant.userId, adoptedAt: input.now ?? new Date() }
    } else if (outcome.outcome === 'rejected') {
      settlement = { status: 'declined', decidedBy: input.tenant.userId }
    } else {
      return
    }
    try {
      await this.improvements.settleProposal(input.tenant.htxCode, input.proposalId, settlement)
    } catch (err) {
      console.error('[DecideProposal] could not move the improvement of proposal', input.proposalId, err)
    }
  }

  /** Never changes the outcome: a failure here is logged, the decision already stands. */
  private async markCampaignPartial(htxCode: string, proposalId: string): Promise<void> {
    if (!this.campaigns) return
    try {
      const draft = await this.campaigns.itemOfDraftCampaign(htxCode, proposalId)
      if (draft) {
        await this.campaigns.setStatus(htxCode, draft.id, {
          to: 'partial',
          from: ['draft'],
          event: { op: 'agent.campaign.item_decided', details: { proposal_id: proposalId } },
        })
      }
    } catch (err) {
      console.error('[DecideProposal] could not move the draft campaign to partial', proposalId, err)
    }
  }

  private async decide(input: DecideProposalInput, seen: { proposal?: Proposal; titleVi?: string }): Promise<DecideProposalOutcome> {
    const proposal = await this.repo.findById(input.tenant.htxCode, input.proposalId)
    if (!proposal) {
      throw new NotFoundError('Không tìm thấy đề xuất')
    }
    seen.proposal = proposal

    await ensureAppActions(proposal.kind)
    const definition = getAction(proposal.kind, input.tenant.htxCode)
    if (!definition) {
      // The app was removed or disabled for this cooperative: its open proposal is over, and the app is not called.
      if (proposal.kind.startsWith('app.')) return this.expireOfGoneApp(input, proposal)
      throw new ValidationError('UNKNOWN_KIND')
    }

    seen.titleVi = definition.titleVi
    // An accountant never learns that a proposal of another kind exists (404, like the detail routes).
    if (!canSeeKind(definition, input.tenant.role)) throw new NotFoundError('Không tìm thấy đề xuất')
    if (!definition.approverRoles.includes(input.tenant.role as ApproverRole)) {
      throw new ForbiddenError('Bạn không có quyền duyệt loại đề xuất này')
    }

    if (proposal.status !== 'proposed') {
      return {
        outcome: 'already_decided',
        by: proposal.decidedByName,
        at: proposal.decidedAt,
        status: proposal.status,
      }
    }

    // Defence in depth: the tick judges eligibility first, but this path never auto-runs what a person must decide.
    if (input.channel === 'autopilot' && (definition.risk !== 'low' || definition.money || definition.foodSafety || definition.autonomy !== 'auto' ||
        proposal.policy?.verdicts.some((v) => v.outcome === 'require_human'))) {
      return { outcome: 'policy_blocked', reasons: [{ rule: 'rbac', reason_vi: 'Việc này cần người duyệt, không tự chạy.' }] }
    }

    // An auto-run acts as the agent, on behalf of the manager who enabled the mode.
    const autopilot =
      input.channel === 'autopilot' ? { actor: `autopilot:${proposal.agent}`, enabledBy: input.tenant.userId } : undefined

    const now = input.now ?? new Date()
    if (proposal.expiresAt.getTime() <= now.getTime()) {
      const changed = await this.repo.markExpired(input.tenant.htxCode, proposal.id, { actorId: input.tenant.userId, autopilot })
      return changed ? { outcome: 'expired' } : this.readConflict(input.tenant.htxCode, proposal.id)
    }

    if (input.decision === 'reject') {
      const note = input.note?.trim() ?? ''
      if (!note || note.length > 500) {
        throw new ValidationError('Vui lòng nhập lý do từ chối (từ 1 đến 500 ký tự)')
      }
      const rejected = await this.repo.markRejected(input.tenant.htxCode, proposal.id, {
        userId: input.tenant.userId,
        userName: input.userName,
        role: input.tenant.role,
        channel: input.channel,
        note,
        editedPayload: null,
      })
      if (!rejected) {
        return this.readConflict(input.tenant.htxCode, proposal.id)
      }
      return { outcome: 'rejected' }
    }

    let effectiveRaw: Record<string, unknown> = { ...proposal.payload }
    let editedForDb: Record<string, unknown> | null = null
    if (input.editedPayload && Object.keys(input.editedPayload).length > 0) {
      for (const key of Object.keys(input.editedPayload)) {
        if (!definition.editableFields.includes(key)) {
          throw new ValidationError(`Trường '${key}' không được phép chỉnh sửa`)
        }
      }
      effectiveRaw = { ...effectiveRaw, ...input.editedPayload }
      editedForDb = input.editedPayload
    }

    const parsedPayload = definition.payloadSchema.safeParse(effectiveRaw)
    if (!parsedPayload.success) {
      throw new ValidationError('INVALID_PAYLOAD')
    }

    let stale: boolean | string
    try {
      stale = await definition.isStale(parsedPayload.data, proposal.evidence, {
        htxCode: input.tenant.htxCode,
        loaders: this.loaders,
      })
    } catch (err) {
      if (err instanceof PolicyCheckUnavailableError) return { outcome: 'check_unavailable' }
      throw err
    }
    if (stale) {
      const reasonVi = typeof stale === 'string' ? stale : undefined
      const changed = await this.repo.markStale(input.tenant.htxCode, proposal.id, { actorId: input.tenant.userId, autopilot, ...(reasonVi && { reasonVi }) })
      // Nothing changed means someone decided it first, which is the more useful answer.
      return changed ? { outcome: 'stale', ...(reasonVi && { reasonVi }) } : this.readConflict(input.tenant.htxCode, proposal.id)
    }

    // Re-judged now, after the stale check and before the claim; a proposal from before 1.34.0 simply has no stored verdicts.
    const policy = await evaluateProposalPolicy(
      {
        stage: 'decide',
        definition,
        payload: parsedPayload.data as Record<string, unknown>,
        origin: proposal.origin,
        risk: proposal.risk,
        requesterRole: proposal.requestedByRole ?? null,
        requestedBy: proposal.requestedBy,
        deciderId: input.tenant.userId,
        actor: input.tenant,
      },
      { check: this.check }
    )
    const blocks = policy.verdicts.filter((v) => v.outcome === 'block')
    if (blocks.length > 0) {
      if (blocks.every((v) => v.rule === 'self_approval')) return { outcome: 'self_approval' }
      return { outcome: 'policy_blocked', reasons: blocks.map(({ rule, reason_vi }) => ({ rule, reason_vi })) }
    }
    if (policy.staleReasonVi) {
      const reasonVi = policy.staleReasonVi
      const changed = await this.repo.markStale(input.tenant.htxCode, proposal.id, { actorId: input.tenant.userId, autopilot, reasonVi })
      return changed ? { outcome: 'stale', reasonVi } : this.readConflict(input.tenant.htxCode, proposal.id)
    }
    if (policy.checkUnavailable) return { outcome: 'check_unavailable' }
    const policyAudit = {
      rules: Array.from(new Set(policy.verdicts.map((v) => v.rule))) as PolicyRule[],
      digest: policyDigest(policy.verdicts),
      // Money keeps the full verdicts and reasons in the approval audit (G1).
      ...(definition.money && { verdicts: policy.verdicts }),
    }

    const claimed = await this.repo.claim(input.tenant.htxCode, proposal.id, {
      userId: input.tenant.userId,
      userName: input.userName,
      role: input.tenant.role,
      channel: input.channel,
      note: input.note?.trim() || null,
      editedPayload: editedForDb,
      autopilot,
      policy: policyAudit,
    })
    if (!claimed) {
      return this.readConflict(input.tenant.htxCode, proposal.id)
    }

    const audit = {
      actorId: input.tenant.userId,
      agent: proposal.agent,
      kind: proposal.kind,
      subjectIds: definition.subjects(parsedPayload.data),
      autopilot,
      policy: policyAudit,
    }
    let result: Record<string, unknown>
    try {
      const executor = this.runExecute ?? ((def, payload, approver, ctx) => def.execute(payload, approver, ctx))
      // A user draft tells the app who asked for it; an agent proposal has no requester to name.
      const requestedBy = this.requesterOf(proposal)
      result = await (requestedBy
        ? executor(definition, parsedPayload.data, input.tenant, { requestedBy })
        : executor(definition, parsedPayload.data, input.tenant))
    } catch (err) {
      // Domain errors are meant for the user; anything else is logged and shown as a generic message.
      const message = err instanceof DomainError ? err.message : GENERIC_EXECUTION_FAILURE
      if (!(err instanceof DomainError)) {
        console.error('[DecideProposal] execution failed for proposal', proposal.id, err)
      }
      await this.repo.markFailed(proposal.id, message, audit)
      return { outcome: 'failed', error: message }
    }

    // The journal change is already committed; a bookkeeping error must not turn it into a failure answer.
    try {
      await this.repo.markExecuted(proposal.id, result, audit)
    } catch (err) {
      console.error('[DecideProposal] could not record execution of proposal', proposal.id, err)
    }
    return { outcome: 'executed', result }
  }

  private requesterOf(proposal: Proposal): ExecuteContext['requestedBy'] {
    if (proposal.origin !== 'user' || !proposal.requestedBy || !proposal.requestedByName || !proposal.requestedByRole) return null
    return { sub: proposal.requestedBy, name: proposal.requestedByName, role: proposal.requestedByRole, at: proposal.createdAt.toISOString() }
  }

  private async expireOfGoneApp(input: DecideProposalInput, proposal: Proposal): Promise<DecideProposalOutcome> {
    // The catalogue load may have expired it just now: that is still the answer, not "someone decided it".
    if (proposal.status === 'expired') return { outcome: 'expired' }
    if (proposal.status !== 'proposed') {
      return { outcome: 'already_decided', by: proposal.decidedByName, at: proposal.decidedAt, status: proposal.status }
    }
    if (await this.repo.markExpired(input.tenant.htxCode, proposal.id, { actorId: input.tenant.userId })) return { outcome: 'expired' }
    const latest = await this.readConflict(input.tenant.htxCode, proposal.id)
    return latest.outcome === 'already_decided' && latest.status === 'expired' ? { outcome: 'expired' } : latest
  }

  private async readConflict(htxCode: string, proposalId: string): Promise<DecideProposalOutcome> {
    const latest = await this.repo.findById(htxCode, proposalId)
    return {
      outcome: 'already_decided',
      by: latest?.decidedByName ?? null,
      at: latest?.decidedAt ?? null,
      status: latest?.status ?? 'approved',
    }
  }
}

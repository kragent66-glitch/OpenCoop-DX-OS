// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { ProposalRepository } from '@/domain/agent/ports/ProposalRepository'
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/domain/errors'
import type { Tenant } from '@/lib/api/tenant'
import { logger } from '@/lib/logger'
import { canSeeKind, ensureAppActions, getAction } from './action-catalog'
import type { DecideProposalInput, DecideProposalOutcome } from './DecideProposalUseCase'
import { isBatchEligible } from './policy'

export const MAX_BATCH_IDS = 50
export const BATCH_BUDGET_MS = 25_000

export type BatchOutcome =
  | DecideProposalOutcome['outcome']
  | 'not_found'
  | 'not_eligible'
  | 'not_processed'

export interface BatchResult {
  id: string
  outcome: BatchOutcome
  message_vi?: string
}

export interface BatchDecideInput {
  ids: string[]
  decision: 'approve' | 'reject'
  note?: string
  tenant: Tenant
  userName: string
}

const GENERIC_FAILURE = 'Không thể thực hiện đề xuất. Vui lòng thử lại sau.'

/**
 * Decides one kind of proposal at once, in request order, through DecideProposalUseCase. Every item is re-checked
 * here: an item that is not batch-eligible is left alone. Once the budget is spent no new item is started.
 */
export class BatchDecideProposalsUseCase {
  constructor(
    private readonly decide: (input: DecideProposalInput) => Promise<DecideProposalOutcome>,
    private readonly repo: Pick<ProposalRepository, 'findById'>,
    private readonly now: () => number = () => Date.now(),
    private readonly budgetMs: number = BATCH_BUDGET_MS
  ) {}

  async execute(input: BatchDecideInput): Promise<BatchResult[]> {
    const startedAt = this.now()
    const note = input.note?.trim()
    if (input.decision === 'reject' && (!note || note.length > 500)) {
      throw new ValidationError('Vui lòng nhập lý do từ chối (từ 1 đến 500 ký tự)')
    }
    const { htxCode } = input.tenant
    const found = await Promise.all(input.ids.map((id) => this.repo.findById(htxCode, id)))
    const kinds = new Set(found.filter((p) => p !== null).map((p) => p!.kind))
    if (kinds.size > 1) throw new ValidationError('Chỉ duyệt cùng lúc các đề xuất cùng loại.', 'BATCH_MIXED_KINDS')
    await ensureAppActions(Array.from(kinds))

    const results: BatchResult[] = []
    for (let index = 0; index < input.ids.length; index += 1) {
      const id = input.ids[index]
      const proposal = found[index]
      if (!proposal) {
        results.push({ id, outcome: 'not_found' })
      } else if (this.now() - startedAt >= this.budgetMs) {
        results.push({ id, outcome: 'not_processed' })
      } else {
        const definition = getAction(proposal.kind, htxCode)
        results.push(
          definition && !canSeeKind(definition, input.tenant.role)
            ? { id, outcome: 'not_found' }
            : definition && !isBatchEligible(definition, proposal)
            ? { id, outcome: 'not_eligible', message_vi: 'Việc này phải duyệt từng cái.' }
            : await this.decideOne(id, input, note)
        )
      }
    }
    return results
  }

  private async decideOne(id: string, input: BatchDecideInput, note: string | undefined): Promise<BatchResult> {
    try {
      const outcome = await this.decide({
        proposalId: id,
        tenant: input.tenant,
        userName: input.userName,
        decision: input.decision,
        note,
        channel: 'web',
      })
      switch (outcome.outcome) {
        case 'failed':
          return { id, outcome: 'failed', message_vi: outcome.error }
        case 'stale':
          return { id, outcome: 'stale', ...(outcome.reasonVi && { message_vi: outcome.reasonVi }) }
        case 'policy_blocked':
          return { id, outcome: 'policy_blocked', message_vi: outcome.reasons.map((r) => r.reason_vi).join(' ') }
        default:
          return { id, outcome: outcome.outcome }
      }
    } catch (err) {
      if (err instanceof NotFoundError) return { id, outcome: 'not_found' }
      if (err instanceof ForbiddenError) return { id, outcome: 'not_eligible', message_vi: err.message }
      if (err instanceof DomainError) return { id, outcome: 'failed', message_vi: err.message }
      logger.error('Batch decision: an item failed', { id, err })
      return { id, outcome: 'failed', message_vi: GENERIC_FAILURE }
    }
  }
}

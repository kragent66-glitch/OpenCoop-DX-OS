// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { Evidence } from '@/domain/agent/proposal'
import type { Tenant } from '@/lib/api/tenant'
import type { CreateProposalInput, CreateProposalUseCase } from '../CreateProposalUseCase'

export interface CreateUserDraftInput {
  tenant: Tenant
  userName: string
  kind: string
  payload: Record<string, unknown>
  /** `telegram:<chat_id>:<message_id>` of the message that started the flow. */
  sourceRef: string
  replyChannel: 'telegram' | 'zalo'
  evidence: Evidence
}

const CHANNEL_NAME = { telegram: 'Telegram', zalo: 'Zalo' } as const

/** A member's confirmed draft of a plugin action: a user-origin proposal through the same policy as every other. */
export class CreateUserDraftUseCase {
  constructor(
    private readonly create: Pick<CreateProposalUseCase, 'execute'>,
    /** Told when a draft was stored (the approvers' Telegram cards); a failure here never fails the draft. */
    private readonly onCreated?: (htxCode: string, proposalId: string) => Promise<void>
  ) {}

  async execute(input: CreateUserDraftInput): Promise<{ id: string } | { deduped: true }> {
    const { tenant } = input
    const proposal: CreateProposalInput = {
      htxCode: tenant.htxCode,
      agent: 'assistant',
      kind: input.kind,
      payload: input.payload,
      reasonVi: `Do ${input.userName} gửi qua ${CHANNEL_NAME[input.replyChannel]}`,
      evidence: input.evidence,
      origin: 'user',
      requestedBy: tenant.userId,
      requestedByName: input.userName.slice(0, 200),
      requesterRole: tenant.role,
      sourceRef: input.sourceRef,
      replyChannel: input.replyChannel,
      channel: input.replyChannel,
    }
    const created = await this.create.execute(proposal)
    if (!created) return { deduped: true }
    await this.onCreated?.(tenant.htxCode, created.id).catch(() => undefined)
    return created
  }
}

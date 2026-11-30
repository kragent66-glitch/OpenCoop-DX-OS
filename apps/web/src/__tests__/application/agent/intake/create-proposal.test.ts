/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { CreateProposalUseCase } from '@/application/agent/CreateProposalUseCase'
import { CreateUserDraftUseCase } from '@/application/agent/intake/CreateUserDraftUseCase'
import { evidenceDigest } from '@/domain/agent/evidence'
import { appActionCatalog } from '@/application/agent/app-actions/default-app-actions'
import { FEED_KIND, shrimpApp } from './plugin.fixture'

jest.mock('@/application/agent/app-actions/default-app-actions', () => {
  const { AppActionCatalog } = jest.requireActual('@/application/agent/app-actions/AppActionCatalog')
  const { shrimpApp: app } = jest.requireActual('./plugin.fixture')
  return {
    appActionCatalog: new AppActionCatalog({ listAgentApps: async () => [app], expireOrphaned: async () => 0 }, jest.fn(), 0),
    appActorCheck: jest.fn(async () => ({ ok: true, reasonVi: '' })),
  }
})

const evidence = { rows: [], sha256: evidenceDigest([]) }
const tenant = { userId: 'u-farmer', role: 'farmer' as const, htxCode: 'ST', htxProfileId: 'p-st' }
const payload = { pond_code: 'A1', feed_type: 'pellet', amount_kg: 12 }

function build(createResult: ({ id: string } | null)[] = [{ id: 'p1' }, { id: 'p2' }]) {
  const queue = [...createResult]
  const repo = { create: jest.fn(async () => queue.shift() ?? null), createdSince: jest.fn(async () => true) }
  const drafts = new CreateUserDraftUseCase(new CreateProposalUseCase(repo))
  return { repo, drafts }
}
const draft = (drafts: CreateUserDraftUseCase, sourceRef: string) =>
  drafts.execute({ tenant, userName: 'Nguyễn Thị Hoa & Co', kind: FEED_KIND, payload, sourceRef, replyChannel: 'telegram', evidence })

beforeAll(async () => {
  expect(shrimpApp.appId).toBe('shrimp-farm')
  await appActionCatalog.ensure()
})

describe('user drafts', () => {
  it('two drafts of one kind with different sources are two proposals, whatever the repeat window says', async () => {
    const { repo, drafts } = build()
    expect(await draft(drafts, 'telegram:42:100')).toEqual({ id: 'p1' })
    expect(await draft(drafts, 'telegram:42:101')).toEqual({ id: 'p2' })
    expect(repo.createdSince).not.toHaveBeenCalled()
    const keys = (repo.create.mock.calls as unknown as [{ dedupeKey: string }][]).map(([r]) => r.dedupeKey)
    expect(keys).toEqual(['user:telegram:42:100', 'user:telegram:42:101'])
  })

  it('records the sender, the role, the channel and the reason', async () => {
    const { repo, drafts } = build()
    await draft(drafts, 'telegram:42:100')
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'assistant',
        origin: 'user',
        requestedBy: 'u-farmer',
        requestedByName: 'Nguyễn Thị Hoa & Co',
        requestedByRole: 'farmer',
        replyChannel: 'telegram',
        sourceRef: 'telegram:42:100',
        reasonVi: 'Do Nguyễn Thị Hoa & Co gửi qua Telegram',
      })
    )
  })

  it('the same source again (the row is already decided, so only the source index can say so) is deduped', async () => {
    const { drafts } = build([{ id: 'p1' }, null])
    expect(await draft(drafts, 'telegram:42:100')).toEqual({ id: 'p1' })
    expect(await draft(drafts, 'telegram:42:100')).toEqual({ deduped: true })
  })
})

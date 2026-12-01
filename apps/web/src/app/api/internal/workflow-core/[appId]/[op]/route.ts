// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ChatSessionService } from '@/application/agent/session/ChatSessionService'
import { WorkflowCoreService, type WorkflowCoreResult } from '@/application/workflow-core/WorkflowCoreService'
import { ForbiddenError, ValidationError } from '@/domain/errors'
import { SCHEDULED_OPS } from '@/domain/workflow-core/ops'
import { PostgresChatSessionRepository } from '@/infrastructure/db/agent/PostgresChatSessionRepository'
import { PrismaTelegramRepository } from '@/infrastructure/db/telegram/PrismaTelegramRepository'
import { PostgresWorkflowCoreStore } from '@/infrastructure/db/workflow-core/PostgresWorkflowCoreStore'
import { CoreAppNotifier } from '@/infrastructure/apps/CoreAppNotifier'
import { requireWorkflowOp, resolveWorkflowHtx } from '@/lib/api/internal-workflow-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

// What an n8n workflow passes through (`={{ $json.body }}` is the event of the event box) or a schedule sends as a fixed object.
// Unknown keys are stripped; the cooperative is the one in the body, checked against the app's enablements below.
const bodySchema = z.object({
  htx_code: z.string().regex(/^[A-Z0-9_-]{1,20}$/).optional(),
  subject: z.string().max(200).nullish(),
  payload: z.record(z.unknown()).optional(),
})

const store = new PostgresWorkflowCoreStore()
const service = new WorkflowCoreService({
  store,
  notifier: new CoreAppNotifier(),
  sessions: new ChatSessionService(new PostgresChatSessionRepository()),
  telegram: new PrismaTelegramRepository(),
})

async function run(request: Request, context: { params: Promise<{ appId: string; op: string }> }) {
  const { appId, op: rawOp } = await context.params
  const { op, manifest } = await requireWorkflowOp(request, appId, rawOp)
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'body')}'`)
  const { htx_code: htxCode, subject, payload } = parsed.data

  // A named cooperative must have the app enabled. A schedule names none: it runs for each cooperative with care on and the app enabled.
  let targets: string[]
  if (htxCode !== undefined) targets = [htxCode]
  else if (SCHEDULED_OPS.includes(op)) targets = await store.careHtxCodes()
  else throw new ValidationError("Invalid field 'htx_code'")

  const results: WorkflowCoreResult[] = []
  for (const code of targets) {
    const htx = await resolveWorkflowHtx(appId, code)
    if (htx === null) {
      if (htxCode !== undefined) throw new ForbiddenError('APP_NOT_ENABLED', 'APP_NOT_ENABLED')
      continue
    }
    results.push(await service.run(op, { appId, manifest, ...htx }, { subject, payload }))
  }
  return NextResponse.json({ data: { op, results } })
}

export const POST = withErrorHandler(run)

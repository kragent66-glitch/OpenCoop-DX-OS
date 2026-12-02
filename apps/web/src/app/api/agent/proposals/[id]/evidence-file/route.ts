// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { canSeeKind, ensureAppActions, getAction, isApproverRole } from '@/application/agent/action-catalog'
import { touchManagerActivity } from '@/application/agent/autopilot/manager-activity'
import { NotFoundError } from '@/domain/errors'
import { MinioAppFileStore } from '@/infrastructure/apps/MinioAppFileStore'
import { PrismaProposalRepository } from '@/infrastructure/db/agent/PrismaProposalRepository'
import { isIntakeKeyOf } from '@/infrastructure/storage/intake-photo-key'
import { MinioDocumentAdapter } from '@/infrastructure/storage/minio-document.adapter'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

const PHOTO_URL_SECONDS = 60
const idSchema = z.string().uuid()

const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status })

/** The approver's view of a draft's photo: a 60 second link, only for a file row of this proposal and this cooperative, only once the scanner called it clean. */
async function getEvidenceFile(request: Request, context: unknown) {
  const session = await auth()
  if (!session?.user) return fail(401, 'UNAUTHORIZED', 'Unauthorized')
  const tenant = await requireTenant()
  if (!isApproverRole(tenant.role)) return fail(403, 'FORBIDDEN', 'Forbidden')
  await touchManagerActivity(tenant.htxCode, tenant.role)

  const { params } = context as { params: Promise<{ id: string }> | { id: string } }
  const { id } = await params
  const key = new URL(request.url).searchParams.get('key')
  if (!idSchema.safeParse(id).success || !key) return fail(400, 'VALIDATION_ERROR', 'Thiếu mã đề xuất hoặc khoá tệp')

  const proposal = await new PrismaProposalRepository().findById(tenant.htxCode, id)
  if (proposal && tenant.role === 'accountant') {
    await ensureAppActions(proposal.kind)
    if (!canSeeKind(getAction(proposal.kind, tenant.htxCode), tenant.role)) throw new NotFoundError('Không tìm thấy tệp')
  }
  const cited = proposal?.evidence.rows.some((row) => row.table === 'file' && row.id === key)
  if (!cited || !isIntakeKeyOf(tenant.htxCode, key)) throw new NotFoundError('Không tìm thấy tệp')

  const status = await new MinioAppFileStore().scanStatus(key)
  if (status === 'pending') return fail(409, 'FILE_PENDING_SCAN', 'Tệp đang được quét, thử lại sau ít phút')
  if (status === 'quarantined') return fail(410, 'FILE_QUARANTINED', 'Tệp đã bị cách ly')
  const url = await new MinioDocumentAdapter().generateDownloadUrl(key, false, PHOTO_URL_SECONDS)
  return NextResponse.redirect(url, 302)
}

export const GET = withErrorHandler(getEvidenceFile)

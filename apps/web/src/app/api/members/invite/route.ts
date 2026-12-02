// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { KeycloakAdminAdapter } from '@/infrastructure/db/auth/keycloak-admin.adapter'
import { InviteMemberUseCase } from '@/application/auth/invite-member.use-case'
import { PrismaHouseholdRepository } from '@/infrastructure/db/farm/PrismaHouseholdRepository'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'
import { PrismaMembershipRepository } from '@/infrastructure/db/auth/PrismaMembershipRepository'
import { z } from 'zod'
import { ValidationError } from '@/domain/errors'
import { isWeakPin } from '@/domain/auth/weak-pin'

const ALLOWED_ROLES = ['farmer', 'officer', 'accountant'] as const

const inviteSchema = z.object({
  fullName: z.string().min(2, 'Tên phải có ít nhất 2 ký tự'),
  phone: z.string().min(10, 'Số điện thoại phải có ít nhất 10 số'),
  pin: z.string(),
  role: z.enum(ALLOWED_ROLES).default('farmer'),
  // Several roles for one person; defaults to [role].
  roles: z.array(z.enum(ALLOWED_ROLES)).min(1, 'Chọn ít nhất một vai').optional(),
  address: z.string().optional(),
}).superRefine((data, ctx) => {
  // Farmer PINs follow the registration rule; staff keep the 6-character minimum.
  const isFarmer = (data.roles ?? [data.role]).includes('farmer')
  if (!isFarmer) {
    if (data.pin.length < 6) ctx.addIssue({ code: 'custom', path: ['pin'], message: 'Mật khẩu phải có ít nhất 6 ký tự' })
    return
  }
  if (!/^[0-9]{6}$/.test(data.pin)) ctx.addIssue({ code: 'custom', path: ['pin'], message: 'Mã PIN phải gồm 6 chữ số' })
  else if (isWeakPin(data.pin)) ctx.addIssue({ code: 'custom', path: ['pin'], message: 'Mã PIN quá dễ đoán, hãy chọn 6 chữ số khác' })
})

const ROLE_LABELS: Record<string, string> = {
  farmer: 'nông dân',
  officer: 'cán bộ kỹ thuật',
  accountant: 'kế toán',
}

async function inviteMember(request: Request) {
  const tenant = await requireTenant()
  if (tenant.role !== 'manager') {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Chỉ Trưởng HTX mới được mời thành viên' } }, { status: 403 })
  }

  const body = await request.json().catch(() => ({}))
  const parse = inviteSchema.safeParse(body)
  if (!parse.success) {
    return NextResponse.json({ error: { code: 'VALIDATION_ERROR', message: parse.error.errors[0]?.message || 'Dữ liệu không hợp lệ' } }, { status: 400 })
  }

  const { fullName, phone } = parse.data
  const roles = Array.from(new Set(parse.data.roles ?? [parse.data.role]))

  try {
    const keycloakAdapter = new KeycloakAdminAdapter()
    const householdRepo = new PrismaHouseholdRepository()
    const htxRepo = new PrismaHtxProfileRepository()
    
    const useCase = new InviteMemberUseCase(keycloakAdapter, householdRepo, htxRepo)
    const result = await useCase.execute({ ...parse.data, roles }, tenant.htxCode)
    await new PrismaMembershipRepository().sync(result.keycloakUserId, tenant.htxProfileId, roles)

    const roleLabel = roles.map((r) => ROLE_LABELS[r] || r).join(', ')

    return NextResponse.json({
      data: {
        ...result,
        username: phone,
        role: roles[0],
        roles,
        message: `Đã tạo tài khoản ${roleLabel} "${fullName}". Đăng nhập bằng SĐT: ${phone}`,
      }
    }, { status: 201 })
  } catch (error: unknown) {
    if (error instanceof ValidationError) throw error
    console.error('Invite Member Error:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: { message: errorMessage } }, { status: 500 })
  }
}

export const POST = withErrorHandler(inviteMember)

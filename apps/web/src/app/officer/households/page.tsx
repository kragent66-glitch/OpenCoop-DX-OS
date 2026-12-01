// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { isTeaOrUnknown } from '@/domain/packs/tea-scope'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'
import { HouseholdManager } from './_components/HouseholdManager'

export default async function OfficerHouseholdsPage() {
  const session = await auth()
  if (!session || session.user?.role !== 'officer') {
    redirect('/login')
  }

  // Packs that cannot be read leave the tea wording, as before packs existed.
  const htx = await Promise.resolve()
    .then(() => new PrismaHtxProfileRepository().findByCode(session.user?.htxCode ?? ''))
    .catch(() => null)

  return <HouseholdManager tea={isTeaOrUnknown(htx?.enabledPacks)} role="officer" />
}

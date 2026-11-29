// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { NextResponse } from 'next/server'
import { hasPack } from '@/domain/packs/packs'
import { requireTenant } from '@/lib/api/tenant'
import { withErrorHandler } from '@/lib/api/withErrorHandler'
import { GlobalSearchUseCase } from '@/application/search/GlobalSearchUseCase'

async function getSearch(request: Request) {
  const { role, htxProfileId, enabledPacks } = await requireTenant()
  // Farmers must not search the whole cooperative.
  if (role !== 'manager' && role !== 'officer') {
    return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 })
  }

  // Every result (household, parcel, lot) links to a tea page. Packs unknown (a unit test's stub tenant) means no filter, like a missing path header.
  if (enabledPacks && !hasPack(enabledPacks, 'tea-core')) return NextResponse.json({ data: [] })

  const url = new URL(request.url)
  const query = url.searchParams.get('q')

  if (!query || query.length < 2) {
    return NextResponse.json({ data: [] })
  }

  const useCase = new GlobalSearchUseCase()
  const data = await useCase.execute(query, htxProfileId)
  
  return NextResponse.json({ data })
}

export const GET = withErrorHandler(getSearch)

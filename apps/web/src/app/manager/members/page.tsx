// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import React from 'react';
import { Metadata } from 'next';
import { auth } from '@/auth';
import { isTeaOrUnknown } from '@/domain/packs/tea-scope';
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository';
import { MemberList } from './_components/member-list';

export const metadata: Metadata = {
  title: 'Quản lý thành viên',
  description: 'Tìm kiếm, lọc và quản lý thành viên trong HTX.',
};

export default async function ManagerMembersPage() {
  const session = await auth();
  // Packs that cannot be read leave the tea columns, as before packs existed.
  const htx = await Promise.resolve()
    .then(() => new PrismaHtxProfileRepository().findByCode(session?.user?.htxCode ?? ''))
    .catch(() => null);
  return <MemberList tea={isTeaOrUnknown(htx?.enabledPacks)} />;
}

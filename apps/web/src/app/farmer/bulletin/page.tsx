// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import React from 'react';
import { auth } from '@/auth';
import { isTeaOrUnknown } from '@/domain/packs/tea-scope';
import { prisma } from '@/infrastructure/db/prisma.client';
import { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client';
import { GatewayBulletinReader } from '@/infrastructure/core/gateway-bulletin-reader';
import { GetAllLatestBulletinsUseCase } from '@/application/useCases/GetAllLatestBulletinsUseCase';
import { BulletinView } from '@/components/features/bulletin/BulletinView';
import { EmptyState } from '@/components/ui';
import kit from '@/components/features/farmer-web/kit.module.css';
import { Newspaper } from 'lucide-react';
import styles from './_components/newsroom.module.css';

export const metadata = {
  title: 'Bản tin',
  description: 'Bản tin của hợp tác xã',
}

export default async function FarmerBulletinPage() {
  const session = await auth();
  const htxCode = session?.user?.htxCode ?? '';
  const useCase = new GetAllLatestBulletinsUseCase(new GatewayBulletinReader(new CoreGatewayClient(session?.user?.role ?? 'farmer')));

  // The page still opens when the bulletins cannot be read.
  const bulletins = await useCase.execute(htxCode).catch(() => []);
  // Packs that cannot be read leave the tea wording, as before packs existed.
  const packs = await Promise.resolve()
    .then(() => prisma.htxProfile.findUnique({ where: { htx_code: htxCode }, select: { enabled_packs: true } }))
    .catch(() => null);
  const tea = isTeaOrUnknown(packs?.enabled_packs);

  return (
    <div className={`${kit.page} ${styles.page}`}>
      <div className={styles.head}>
        <div>
          <h1>Bản tin</h1>
          <p>{tea ? 'Thị trường, thời tiết và kỹ thuật canh tác chè, từ HTX và nguồn chính thống' : 'Thị trường, thời tiết và kỹ thuật canh tác, từ HTX và nguồn chính thống'}</p>
        </div>
      </div>

      {bulletins.length === 0
        ? <EmptyState icon={<Newspaper />} title="Chưa có bản tin nào" />
        : bulletins.map(bulletin => <BulletinView key={bulletin.id} bulletin={bulletin} />)}
    </div>
  );
}

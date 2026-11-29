// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import styles from '@/components/features/processing/processing.module.css'
import landscape from '@/components/features/weighing/weighing.module.css'
import { ProcessingList } from '@/components/features/processing/ProcessingList'
import { ForecastBlock } from '@/components/features/forecast/ForecastBlock'
import { forecastForHtx } from '@/lib/forecast/forecast-page'

export default async function ManagerProcessingPage() {
  const session = await auth()
  if (!session || session.user?.role !== 'manager') redirect('/login')
  const forecast = await forecastForHtx(session.user.htxCode)

  return (
    <div className={landscape.weighingPage}>
      <header className={`${landscape.weighingHero} ${styles.workshopHero}`}>
        <div>
          <h1>Xưởng sao sấy</h1>
          <p>Quản lý hoạt động sao sấy, theo dõi khối lượng và chất lượng chế biến.</p>
        </div>
      </header>
      <ProcessingList basePath="/manager" />
      <ForecastBlock forecast={forecast} />
    </div>
  )
}

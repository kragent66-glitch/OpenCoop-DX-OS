// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { redirect } from 'next/navigation'
import { FileCheck2 } from 'lucide-react'
import { auth } from '@/auth'
import { PageHeader } from '@/components/ui/PageHeader'
import landscape from '@/components/features/weighing/weighing.module.css'
import styles from '@/components/features/report/report.module.css'
import { ReportPicker } from '@/components/features/report/ReportPicker'

export default async function ManagerReportsPage() {
  const session = await auth()
  if (!session || session.user?.role !== 'manager') redirect('/login')

  return (
    <div className={landscape.weighingPage}>
      <div className={`${landscape.weighingHero} ${styles.pickerHero}`}>
        <PageHeader icon={<FileCheck2 />} title="Báo cáo vụ / năm"
          description="Báo cáo cho Ban quản trị, thành viên, cơ quan quản lý và đối tác. In hoặc tải CSV từng phần theo kỳ đã chọn." />
      </div>
      <ReportPicker basePath="/manager" />
    </div>
  )
}

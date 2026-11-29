// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import { InputsPanel } from '@/components/features/ledger/InputsPanel'
import styles from '@/components/features/ledger/ledger.module.css'

export default function ManagerInputsPage() {
  return (
    <div className={styles.inputsPage}>
      <header className={styles.inputsHero}>
        <div>
          <h1>Vật tư</h1>
          <p>Quản lý vật tư phục vụ sản xuất, cấp ứng và theo dõi ứng vật tư cho thành viên HTX.</p>
        </div>
      </header>
      <InputsPanel managerView />
    </div>
  )
}

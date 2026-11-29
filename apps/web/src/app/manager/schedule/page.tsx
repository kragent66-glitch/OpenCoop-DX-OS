// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import React from 'react'
import { HarvestCalendar } from '@/components/features/schedule/HarvestCalendar'

import scenery from '../dashboard/Dashboard.module.css'

export default function ManagerSchedulePage() {
  return (
    <div className={scenery.schedule}>
      <HarvestCalendar userRole="MANAGER" />
    </div>
  )
}

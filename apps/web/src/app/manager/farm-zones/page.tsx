// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import dynamic from 'next/dynamic'

const FarmZoneWorkspace = dynamic(() => import('./_components/FarmZoneWorkspace'), {
  ssr: false,
  loading: () => <p role="status">Đang tải vùng trồng…</p>,
})

export default function Page() {
  return <FarmZoneWorkspace />
}

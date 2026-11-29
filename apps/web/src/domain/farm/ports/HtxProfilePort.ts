// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

export interface HtxProfile {
  id: string
  name: string
  enabledPacks?: string[]
  // Add other fields as needed
}

export interface HtxProfilePort {
  findByCode(htxCode: string): Promise<HtxProfile | null>
}

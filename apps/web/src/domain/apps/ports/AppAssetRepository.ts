// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The part of the resolved app caller the asset API needs; AppCallerContext satisfies it. The htx is the context's, never the request's. */
export interface AppAssetContext {
  appId: string
  htxCode: string
  actor: string
}

export const KIND_RE = /^[a-z][a-z0-9_]{1,30}$/
export const ASSET_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
export const NGSI_TYPE_RE = /^[A-Z][A-Za-z0-9_]{1,40}$/
export const MAX_ACTIVE_ASSETS = 1000
export const MAX_ATTRIBUTES_BYTES = 4 * 1024
export const MAX_READINGS = 1000

export interface AssetSensor {
  name: string
  unit: string
  min: number
  max: number
}

/** A kind the app declared in telemetry.asset_types. */
export interface AppAssetKind {
  kind: string
  ngsiType: string | null
  sensors: AssetSensor[]
}

export interface AppAsset {
  kind: string
  code: string
  name: string | null
  attributes: Record<string, unknown>
  active: boolean
  registeredAt: Date
}

export interface AppAssetInput {
  kind: string
  code: string
  name: string
  attributes: Record<string, unknown>
}

export interface AppReading {
  sensor: string
  ts: Date
  value: number
}

export interface AppReadingQuery {
  kind: string
  code: string
  sensor?: string
  from?: Date
  to?: Date
  limit: number
}

/** An active asset with the newest reading of each sensor. */
export interface AppAssetEntity {
  kind: string
  code: string
  name: string | null
  attributes: Record<string, unknown>
  ngsiType: string | null
  latest: AppReading[]
}

/**
 * Assets of the kinds one app declared, inside one cooperative. Nothing here deletes: an asset only becomes inactive and
 * its readings stay (spec R2). Every method is filtered by ctx.htxCode and by the app's own kinds.
 */
export interface AppAssetRepository {
  /** The kind when this app declared it and it is active, else null (also for plot, batch and the kinds of other apps). */
  findOwnedKind(appId: string, kind: string): Promise<AppAssetKind | null>
  /** Registers or updates, and reactivates an inactive asset. Throws ConflictError ASSET_LIMIT when it would pass `maxActive`. */
  upsert(ctx: AppAssetContext, input: AppAssetInput, maxActive: number): Promise<{ created: boolean }>
  list(ctx: AppAssetContext, kind?: string): Promise<AppAsset[]>
  /** False when the asset does not exist. Already inactive counts as done. */
  deactivate(ctx: AppAssetContext, kind: string, code: string): Promise<boolean>
  /** Newest first. */
  readings(ctx: AppAssetContext, query: AppReadingQuery): Promise<AppReading[]>
  entities(ctx: AppAssetContext): Promise<AppAssetEntity[]>
}

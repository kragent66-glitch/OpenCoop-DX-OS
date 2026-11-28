// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import {
  AppStoreError,
  type AppStoreRepository,
  type AppStoreSnapshot,
  type AppStoreStatus,
  type CatalogApp,
  type InstallPhase,
  STORE_CATEGORIES,
  STORE_ICONS,
  type StoreAction,
  type StoreApp,
  type StoreAppDetail,
  type StoreCategory,
  type StoreCreatedApp,
  type StoreHistoryEntry,
} from '@/domain/entities/app-store'
import type { FeedLoader } from '@/application/apps/app-feed'
import type { InstalledApp } from '@/domain/entities/installed-app'
import { logger } from '@/lib/logger'
import { isLabsEnabled } from '@/lib/labs'
import { installPreview } from '@/application/apps/install-preview'

/** First match wins: open request, then enablement for every HTX, then for this HTX, then a failed last request. */
export function appStatus(appId: string, snapshot: AppStoreSnapshot, htxCode: string): { status: AppStoreStatus; error: string | null } {
  const open = snapshot.open.find(request => request.appId === appId)
  if (open) return { status: open.action === 'ENABLE' ? 'installing' : 'removing', error: null }
  const enablements = snapshot.enablements.filter(enablement => enablement.appId === appId)
  if (enablements.some(enablement => enablement.htxCode === '*')) return { status: 'enabled_all', error: null }
  if (enablements.some(enablement => enablement.htxCode === htxCode)) return { status: 'enabled', error: null }
  const latest = snapshot.latest.find(request => request.appId === appId)
  if (latest?.status === 'FAILED') return { status: 'failed', error: latest.error }
  return { status: 'available', error: null }
}

/** Phase of the open request, or of the newest request when it failed. */
function appPhase(appId: string, snapshot: AppStoreSnapshot): InstallPhase | null {
  const open = snapshot.open.find(request => request.appId === appId)
  if (open) return open.phase ?? null
  const latest = snapshot.latest.find(request => request.appId === appId)
  return latest?.status === 'FAILED' ? (latest.phase ?? null) : null
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

/** The manifest `store` block of a row; a wrong shape degrades to empty values and never throws. */
function parseStore(raw: unknown) {
  const store = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const category = STORE_CATEGORIES.find(item => item === store.category) ?? null
  const icon = STORE_ICONS.find(item => item === store.icon) ?? null
  const about = typeof store.about === 'string' ? store.about.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean) : []
  return {
    category: category as StoreCategory | null,
    icon: icon as string | null,
    about,
    data: strings(store.data),
    personalData: typeof store.personal_data === 'string' ? store.personal_data : null,
    coreReads: strings(store.core_reads),
  }
}

function toCard(app: CatalogApp, snapshot: AppStoreSnapshot, htxCode: string): StoreApp {
  const { status, error } = appStatus(app.id, snapshot, htxCode)
  const { category, icon } = parseStore(app.store)
  const usable = status === 'enabled' || status === 'enabled_all'
  const entry = usable ? app.menu.find(item => item.roles.includes('manager')) : undefined
  const { menu: _menu, hasDatabase: _db, requiresCore: _core, store: _store, ownerHtx, buildRequestId, ...card } = app
  return {
    ...card,
    ...(ownerHtx ? { generated: true, buildRequestId: buildRequestId ?? null } : {}),
    status,
    error,
    category,
    icon,
    phase: appPhase(app.id, snapshot),
    openHref: entry ? `/manager/apps/${app.id}${entry.path === '/' ? '' : entry.path}` : null,
  }
}

const REFUSALS: Record<StoreAction, Partial<Record<AppStoreStatus, AppStoreError>>> = {
  ENABLE: {
    installing: new AppStoreError('REQUEST_OPEN', 'Ứng dụng này đang được xử lý. Vui lòng đợi.'),
    removing: new AppStoreError('REQUEST_OPEN', 'Ứng dụng này đang được xử lý. Vui lòng đợi.'),
    enabled: new AppStoreError('ALREADY_ENABLED', 'HTX đã cài ứng dụng này.'),
    enabled_all: new AppStoreError('ENABLED_FOR_ALL', 'Ứng dụng đã được quản trị máy chủ cài cho mọi HTX.'),
  },
  DISABLE: {
    installing: new AppStoreError('REQUEST_OPEN', 'Ứng dụng này đang được xử lý. Vui lòng đợi.'),
    removing: new AppStoreError('REQUEST_OPEN', 'Ứng dụng này đang được xử lý. Vui lòng đợi.'),
    available: new AppStoreError('NOT_ENABLED', 'HTX chưa cài ứng dụng này.'),
    failed: new AppStoreError('NOT_ENABLED', 'HTX chưa cài ứng dụng này.'),
    enabled_all: new AppStoreError('ENABLED_FOR_ALL', 'Ứng dụng đã được quản trị máy chủ cài cho mọi HTX.'),
  },
}

/** Where the apps made inside the HTX come from: the enabled apps and the loader of their feed. */
export interface CreatedAppsSource {
  apps: { list: (htxCode: string | null) => Promise<InstalledApp[]> }
  loadFeed: FeedLoader
}

/** Mini-apps whose job the core now does (S3 weighing station, S4 supplies). Hidden unless labs is on. */
export const MERGED_INTO_CORE = ['leaf-purchase', 'farm-supply'] as const
export const MERGED_INTO_CORE_NOTE = 'Đã hợp nhất vào lõi'
/** Frozen by ADR 0005 and not advertised (README, site): htx-dashboard went into the director board, hub-mobile is the
 * mobile client's download page. Hidden unless labs is on, like the merged apps; the board still links an HTX that has
 * htx-dashboard enabled. */
export const FROZEN_APPS = ['htx-dashboard', 'hub-mobile'] as const
export const FROZEN_NOTE = 'Đang đóng băng'
const isFrozen = (appId: string): boolean => (FROZEN_APPS as readonly string[]).includes(appId)
/** True for every app the store and the mini-app menu hide unless labs is on (merged into the core, or frozen). */
export const isMergedIntoCore = (appId: string): boolean => (MERGED_INTO_CORE as readonly string[]).includes(appId) || isFrozen(appId)
const hiddenNote = (appId: string): string => (isFrozen(appId) ? FROZEN_NOTE : MERGED_INTO_CORE_NOTE)

const managerHref = (appId: string, path: string) => `/manager/apps/${appId}${path}`

export class AppStoreUseCase {
  constructor(
    private readonly repository: AppStoreRepository,
    private readonly createdSource?: CreatedAppsSource,
    private readonly labs: () => boolean = isLabsEnabled,
  ) {}

  private hidden(appId: string): boolean {
    return isMergedIntoCore(appId) && !this.labs()
  }

  /** The manager's feed of every enabled app that declares one; a failure here never breaks the store. */
  private async created(htxCode: string): Promise<StoreCreatedApp[]> {
    if (!this.createdSource) return []
    try {
      const apps = (await this.createdSource.apps.list(htxCode)).filter(app => app.feed && !this.hidden(app.id))
      return await Promise.all(
        apps.map(async app => {
          const feed = await this.createdSource!.loadFeed(app, 'manager', htxCode)
          return {
            appId: app.id,
            appName: app.name,
            create: feed.create && { label: feed.create.label, href: managerHref(app.id, feed.create.path) },
            entries: feed.entries.map(({ label, description, icon, path }) => ({ label, description, icon, href: managerHref(app.id, path) })),
          }
        }),
      )
    } catch (cause) {
      logger.error('Created apps unavailable', { cause })
      return []
    }
  }

  async list(htxCode: string): Promise<{ workerAlive: boolean; apps: StoreApp[]; created: StoreCreatedApp[] }> {
    const [snapshot, workerAlive, created] = await Promise.all([this.repository.snapshot(htxCode), this.repository.workerAlive(), this.created(htxCode)])
    return { workerAlive, apps: snapshot.apps.filter(app => !this.hidden(app.id)).map(app => toCard(app, snapshot, htxCode)), created }
  }

  async detail(htxCode: string, appId: string): Promise<StoreAppDetail> {
    const snapshot = await this.repository.snapshot(htxCode)
    const app = snapshot.apps.find(item => item.id === appId)
    if (!app) throw new AppStoreError('APP_NOT_FOUND', 'Không có ứng dụng này trong kho.')
    const [shots, history] = await Promise.all([this.repository.screenshots(appId), this.repository.history(htxCode, appId, 20)])
    const card = toCard(app, snapshot, htxCode)
    const { about, data, personalData, coreReads } = parseStore(app.store)
    const usable = card.status === 'enabled' || card.status === 'enabled_all'
    return {
      ...card,
      about,
      menu: app.menu,
      data,
      personalData,
      coreReads,
      requiresCore: app.requiresCore ?? '',
      hasDatabase: app.hasDatabase,
      publicUrl: app.hasPublic && usable ? `/apps/${app.id}/public/${htxCode}` : null,
      preview: installPreview({ ...app, coreReads }, htxCode, usable),
      screenshots: shots.map(shot => ({ ...shot, url: `/api/app-store/apps/${app.id}/screenshots/${shot.position}` })),
      history,
      mergedIntoCore: this.hidden(appId),
      mergedIntoCoreNote: this.hidden(appId) ? hiddenNote(appId) : null,
    }
  }

  history(htxCode: string): Promise<StoreHistoryEntry[]> {
    return this.repository.history(htxCode, null, 50)
  }

  screenshot(appId: string, position: number) {
    return this.repository.screenshot(appId, position)
  }

  /** Queues an install or removal for the caller's HTX; the worker does it later. */
  async requestChange(tenant: { htxCode: string; userId: string; userName: string | null }, appId: string, action: StoreAction): Promise<'installing' | 'removing'> {
    if (this.hidden(appId)) throw new AppStoreError('MERGED_INTO_CORE', `${hiddenNote(appId)}: ứng dụng này không còn cài riêng.`)
    const snapshot = await this.repository.snapshot(tenant.htxCode)
    if (!snapshot.apps.some(app => app.id === appId)) throw new AppStoreError('APP_NOT_FOUND', 'Không có ứng dụng này trong kho.')
    const refusal = REFUSALS[action][appStatus(appId, snapshot, tenant.htxCode).status]
    if (refusal) throw refusal
    await this.repository.createRequest(appId, tenant.htxCode, action, tenant.userId, tenant.userName)
    return action === 'ENABLE' ? 'installing' : 'removing'
  }
}

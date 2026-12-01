// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ForbiddenError, NotFoundError } from '@/domain/errors'
import { isWorkflowCoreOp, type WorkflowCoreOp } from '@/domain/workflow-core/ops'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { requireGateway } from './internal-gateway-auth'

export interface WorkflowCallerDeps {
  findApp(appId: string): Promise<{ manifest: Record<string, unknown> } | null>
  isEnabledFor(appId: string, htxCode: string): Promise<boolean>
  findHtx(htxCode: string): Promise<{ id: string } | null>
}

const installedApps = new PrismaInstalledAppRepository()
const htxProfiles = new PrismaHtxProfileRepository()

export const defaultWorkflowCallerDeps: WorkflowCallerDeps = {
  findApp: async (appId) => {
    const manifest = await installedApps.findManifest(appId)
    return manifest ? { manifest } : null
  },
  isEnabledFor: (appId, htxCode) => installedApps.isEnabledFor(appId, htxCode),
  findHtx: (htxCode) => htxProfiles.findByCode(htxCode),
}

function declaredOps(manifest: Record<string, unknown>): Set<string> {
  const items = Array.isArray(manifest.workflows) ? manifest.workflows : []
  return new Set(items.flatMap((w) => (Array.isArray((w as { ops?: unknown }).ops) ? ((w as { ops: unknown[] }).ops.filter((o) => typeof o === 'string') as string[]) : [])))
}

/**
 * `/api/internal/workflow-core/[appId]/[op]`, first half: the request came through the gateway (which fixed the app id in the
 * path), the app is installed, and the op is both in the fixed list and declared by that app's manifest (`workflows[].ops`).
 */
export async function requireWorkflowOp(
  req: Request,
  appId: string,
  op: string,
  deps: WorkflowCallerDeps = defaultWorkflowCallerDeps,
): Promise<{ appId: string; op: WorkflowCoreOp; manifest: Record<string, unknown> }> {
  requireGateway(req)
  const app = await deps.findApp(appId)
  if (!app) throw new NotFoundError('App not installed')
  if (!isWorkflowCoreOp(op) || !declaredOps(app.manifest).has(op)) throw new ForbiddenError('OP_NOT_DECLARED', 'OP_NOT_DECLARED')
  return { appId, op, manifest: app.manifest }
}

/** Second half, per cooperative: it exists and the app is enabled for it (`*` counts, and so does the app's pack rule). */
export async function resolveWorkflowHtx(appId: string, htxCode: string, deps: WorkflowCallerDeps = defaultWorkflowCallerDeps): Promise<{ htxCode: string; htxProfileId: string } | null> {
  const htx = await deps.findHtx(htxCode)
  if (!htx || !(await deps.isEnabledFor(appId, htxCode))) return null
  return { htxCode, htxProfileId: htx.id }
}

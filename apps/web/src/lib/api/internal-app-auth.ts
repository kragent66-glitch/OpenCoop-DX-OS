// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import type { UserTokenVerifier, VerifiedUserToken } from '@/domain/auth/ports/UserTokenVerifier'
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@/domain/errors'
import { HTX_CODE_RE, KeycloakUserTokenVerifier } from '@/infrastructure/auth/agent-token-verifier'
import { PrismaInstalledAppRepository } from '@/infrastructure/db/repositories/prisma-installed-app-repository'
import { PrismaHtxProfileRepository } from '@/infrastructure/db/farm/PrismaHtxProfileRepository'
import { requireGateway } from './internal-gateway-auth'

export type AppService = 'audit' | 'events' | 'files' | 'notify' | 'reads' | 'telemetry'

export interface AppCallerContext {
  appId: string
  htxCode: string
  htxProfileId: string
  /** `user:<sub>` in user mode, `app:<id>` in app mode (the form PrismaProposalRepository writes to dxos.actor). */
  actor: string
  mode: 'user' | 'app'
  manifest: Record<string, unknown>
}

export interface AppCallerDeps {
  findApp(appId: string): Promise<{ manifest: Record<string, unknown> } | null>
  isEnabledFor(appId: string, htxCode: string): Promise<boolean>
  verifyUser: UserTokenVerifier['verify']
  findHtx(htxCode: string): Promise<{ id: string } | null>
}

const installedApps = new PrismaInstalledAppRepository()
const htxProfiles = new PrismaHtxProfileRepository()
const userVerifier = new KeycloakUserTokenVerifier()

const defaultDeps: AppCallerDeps = {
  findApp: async (appId) => {
    const manifest = await installedApps.findManifest(appId)
    return manifest ? { manifest } : null
  },
  isEnabledFor: (appId, htxCode) => installedApps.isEnabledFor(appId, htxCode),
  verifyUser: (token) => userVerifier.verify(token),
  findHtx: (htxCode) => htxProfiles.findByCode(htxCode),
}

const denied = (code: string) => new ForbiddenError(code, code)

function declares(manifest: Record<string, unknown>, service: AppService): boolean {
  if (service === 'telemetry') {
    const telemetry = manifest.telemetry as { asset_types?: unknown } | undefined
    return telemetry?.asset_types !== undefined && telemetry.asset_types !== null
  }
  if (service === 'reads') {
    const use = (manifest.reads as { use?: unknown } | undefined)?.use
    return Array.isArray(use) && use.length > 0
  }
  const services = (manifest.requires as { services?: unknown } | undefined)?.services
  return Array.isArray(services) && services.includes(service)
}

/** In user mode the token decides the htx; a bearer that is present but refused never falls back to app mode. */
async function userModeHtx(token: string, claimed: string | null, verify: AppCallerDeps['verifyUser']) {
  let verified: VerifiedUserToken
  try {
    verified = await verify(token)
  } catch {
    throw new UnauthorizedError('Invalid user token')
  }
  if (claimed !== null && claimed !== verified.htxCode) throw denied('HTX_MISMATCH')
  return verified
}

/**
 * `/api/internal/app-core/[appId]/*`: who is calling the core, for which cooperative, and may it use `service`.
 * The app id comes from the path the gateway rewrote, never from a header the app sent. The htx comes from the
 * verified user token, or (app mode) from `X-Dxos-Htx` checked against the app's enablements; never from a body.
 */
export async function requireAppCaller(
  req: Request,
  appId: string,
  service: AppService,
  deps: AppCallerDeps = defaultDeps,
): Promise<AppCallerContext> {
  requireGateway(req)
  const app = await deps.findApp(appId)
  if (!app) throw new NotFoundError('App not installed')

  const claimed = req.headers.get('x-dxos-htx')
  const authHeader = req.headers.get('authorization')
  let who: Pick<AppCallerContext, 'htxCode' | 'actor' | 'mode'>
  if (authHeader !== null) {
    const token = authHeader.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) throw new UnauthorizedError('Invalid bearer token')
    const verified = await userModeHtx(token, claimed, deps.verifyUser)
    who = { htxCode: verified.htxCode, actor: `user:${verified.sub}`, mode: 'user' }
  } else {
    if (claimed === null || !HTX_CODE_RE.test(claimed)) throw new ValidationError('X-Dxos-Htx is required', 'HTX_REQUIRED')
    who = { htxCode: claimed, actor: `app:${appId}`, mode: 'app' }
  }
  const { htxCode } = who

  const htx = await deps.findHtx(htxCode)
  if (!htx) throw denied('APP_NOT_ENABLED')
  if (!(await deps.isEnabledFor(appId, htxCode))) throw denied('APP_NOT_ENABLED')
  if (!declares(app.manifest, service)) throw denied('SERVICE_NOT_DECLARED')
  return { appId, ...who, htxProfileId: htx.id, manifest: app.manifest }
}

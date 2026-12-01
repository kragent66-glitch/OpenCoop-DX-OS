// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ValidationError } from '@/domain/errors'
import { APP_NOTIFY_ROLES as ROLES } from '@/domain/apps/ports/AppNotifier'
import { CoreAppNotifier } from '@/infrastructure/apps/CoreAppNotifier'
import { escapeRe } from '@/lib/api/app-files'
import { requireAppCaller } from '@/lib/api/internal-app-auth'
import { jsonBody } from '@/lib/api/route-helpers'
import { withErrorHandler } from '@/lib/api/withErrorHandler'

export const dynamic = 'force-dynamic'

/** Only the calling app's own area: `/<role>/apps/<appId>[/...]`, no `..`, no `//`, no `%` (an encoded dot segment), no backslash. */
function linkInAppArea(link: string, appId: string): boolean {
  const area = new RegExp(`^/(${ROLES.join('|')})/apps/${escapeRe(appId)}(/[A-Za-z0-9._~/-]*)?$`)
  return area.test(link) && !/(^|\/)\.\.(\/|$)|\/\//.test(link)
}

// Unknown keys are stripped (an htx_code in the body goes nowhere); `.strict()` on each audience makes roles together with users fail.
const bodySchema = z.object({
  audience: z.union([
    z.object({ roles: z.array(z.enum(ROLES)).min(1).max(ROLES.length) }).strict(),
    z.object({ users: z.array(z.string().min(1).max(100)).min(1).max(20) }).strict(),
  ]),
  title_vi: z.string().min(1).max(80),
  body_vi: z.string().min(1).max(500),
  link: z.string().max(300).optional(),
  channels: z.array(z.enum(['in_app', 'telegram', 'zalo'])).min(1).max(3),
})

const notifier = new CoreAppNotifier()

async function notify(request: Request, context: { params: Promise<{ appId: string }> }) {
  const { appId } = await context.params
  const caller = await requireAppCaller(request, appId, 'notify')
  const parsed = bodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) throw new ValidationError(`Invalid field '${String(parsed.error.issues[0].path[0] ?? 'body')}'`)
  const body = parsed.data
  if (body.link !== undefined && !linkInAppArea(body.link, appId)) throw new ValidationError("Invalid field 'link'")

  const result = await notifier.send(caller, {
    audience: body.audience,
    title: body.title_vi,
    body: body.body_vi,
    ...(body.link === undefined ? {} : { link: body.link }),
    channels: Array.from(new Set(body.channels)),
  })
  if (result.limited) {
    return NextResponse.json(
      { error: { code: 'RATE_LIMITED', message: 'At most 30 notifications an hour for one app and one cooperative' } },
      { status: 429 },
    )
  }
  return NextResponse.json({ queued: result.queued }, { status: 202 })
}

export const POST = withErrorHandler(notify)

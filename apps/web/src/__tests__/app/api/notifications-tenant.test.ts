/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { auth } from '@/auth'
import { prisma } from '@/infrastructure/db/prisma.client'
import { GET as getNotifications } from '@/app/api/notifications/route'
import { GET as stream } from '@/app/api/notifications/stream/route'
import { PrismaNotificationRepository } from '@/infrastructure/db/notification/prisma-notification-repository'
import { PrismaJournalRepository } from '@/infrastructure/db/journal/PrismaJournalRepository'
import { sseEmitter, SSE_EVENTS } from '@/lib/sse-emitter'

jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn().mockResolvedValue('tok') }))
jest.mock('@/auth', () => ({ auth: jest.fn() }))
// The event of each notification is covered by outbox-producers/notification.test.ts.
jest.mock('@/infrastructure/db/outbox/emit-event', () => ({ emitEvent: jest.fn() }))
jest.mock('@/infrastructure/db/outbox/emit-notification-created', () => ({ emitNotificationsCreated: jest.fn() }))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    htxProfile: { findUnique: jest.fn() },
    parcel: { findUnique: jest.fn() },
    notification: { create: jest.fn(), findMany: jest.fn() },
    weatherCache: { findFirst: jest.fn() },
    parcelCropCycle: { findMany: jest.fn().mockResolvedValue([]) },
    journalEntry: { create: jest.fn(), delete: jest.fn(), findUnique: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
  },
}))

const mock = (fn: unknown) => fn as jest.Mock
const scoped = {
  OR: [
    { recipient_id: 'u1' },
    { recipient_id: null, htx_profile_id: 'htx-tc' },
    { recipient_id: null, htx_profile_id: null, type: 'SYSTEM', sender_id: null },
  ],
}

function signIn(htxCode: string | null, role = 'officer') {
  mock(auth).mockResolvedValue({ user: { id: 'u1', role, htxCode } })
}

// The list of every role but the accountant is read through the gateway.
const coreFetch = jest.fn()
const coreRequest = () => {
  const [, init] = coreFetch.mock.calls[0]
  return { role: init.headers['x-hasura-role'], body: JSON.parse(init.body) }
}
const coreRow = { id: 'n1', type: 'SYSTEM', title: 't', body: 'b', recipient_id: null, household_id: null, sender_id: null, is_read: false, deep_link_url: null, tts_text: null, created_at: '2026-07-20T01:02:03' }

beforeEach(() => {
  jest.clearAllMocks()
  mock(prisma.htxProfile.findUnique).mockImplementation(async ({ where }) =>
    where.htx_code === 'TC' ? { id: 'htx-tc', name: 'HTX Tân Cương' } : null
  )
  mock(prisma.notification.findMany).mockResolvedValue([])
  mock(prisma.notification.create).mockResolvedValue({ recipient_id: null })
  mock(prisma.$transaction).mockImplementation(async (run) => run(prisma))
  coreFetch.mockImplementation(async () => new Response(JSON.stringify({ data: { notifications: [] } })))
  global.fetch = coreFetch as unknown as typeof fetch
})

const list = () => getNotifications(new Request('http://localhost/api/notifications?limit=5'), {})

describe('reading notifications', () => {
  test('the list is read through the gateway as the role, and Hasura keeps the user rows and the broadcasts of the caller HTX', async () => {
    signIn('TC')
    expect((await list()).status).toBe(200)
    expect(coreRequest().role).toBe('officer')
    expect(coreRequest().body.variables).toEqual({ where: {}, limit: 5 })
    expect(prisma.notification.findMany).not.toHaveBeenCalled()
  })

  test('the unread count comes from the rows the gateway returned', async () => {
    signIn('TC')
    coreFetch.mockImplementation(async () => new Response(JSON.stringify({ data: { notifications: [coreRow, { ...coreRow, id: 'n2', is_read: true }] } })))
    expect((await (await list()).json()).data.unreadCount).toBe(1)
  })

  test('a filter that names no notification type is a 400 before any gateway call', async () => {
    signIn('TC')
    const response = await getNotifications(new Request('http://localhost/api/notifications?filter=nonsense'), {})
    expect(response.status).toBe(400)
    expect(coreFetch).not.toHaveBeenCalled()
  })

  test('the limit is honoured with no filter, and a bad or missing limit falls back to 5', async () => {
    signIn('TC')
    for (const [query, limit] of [['?limit=20', 20], ['?limit=100', 100], ['?limit=150', 100], ['?limit=0', 5], ['?limit=abc', 5], ['', 5]] as const) {
      coreFetch.mockClear()
      expect((await getNotifications(new Request(`http://localhost/api/notifications${query}`), {})).status).toBe(200)
      expect(coreRequest().body.variables.limit).toBe(limit)
    }
  })

  test('a gateway that cannot answer is a 503 and the rows are never read from Prisma', async () => {
    signIn('TC')
    coreFetch.mockImplementation(async () => new Response('{}', { status: 502 }))
    expect((await list()).status).toBe(503)
    expect(prisma.notification.findMany).not.toHaveBeenCalled()
  })

  test('a caller without an HTX gets 403 NO_HTX and no rows are read', async () => {
    signIn(null)
    const response = await list()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('NO_HTX')
    expect(prisma.notification.findMany).not.toHaveBeenCalled()
  })

  test('the stream re-reads only the rows the caller may see', async () => {
    signIn('TC')
    const abort = new AbortController()
    const response = await stream(new Request('http://localhost/api/notifications/stream', { signal: abort.signal }), {})
    try {
      expect(response.status).toBe(200)
      sseEmitter.emit(SSE_EVENTS.NEW_NOTIFICATION, { broadcast: true })
      await new Promise((resolve) => setImmediate(resolve))
      // The same rule as the list of the gateway roles: own rows or broadcasts of the cooperative, never the n8n row with no owner.
      expect(mock(prisma.notification.findMany).mock.calls[0][0].where).toEqual({ OR: scoped.OR.slice(0, 2), is_read: false })
    } finally {
      abort.abort()
    }
  })

  test('the stream refuses a caller without an HTX', async () => {
    signIn(null)
    const response = await stream(new Request('http://localhost/api/notifications/stream'), {})
    expect(response.status).toBe(403)
    expect(prisma.notification.findMany).not.toHaveBeenCalled()
  })
})

describe('which null-recipient rows a user can see', () => {
  type Row = { id: string; type: string; recipient_id: null; htx_profile_id: string | null; sender_id: string | null }
  type Where = { OR: Record<string, unknown>[] }
  const notice = (id: string, type: string, htx_profile_id: string | null, sender_id: string | null = null): Row => ({
    id,
    type,
    recipient_id: null,
    htx_profile_id,
    sender_id,
  })

  // Applies the real where clause, so these assert who sees a row rather than the shape of the query.
  function store(rows: Row[]) {
    mock(prisma.htxProfile.findUnique).mockImplementation(async ({ where }) => ({ id: `htx-${where.htx_code.toLowerCase()}`, name: 'x' }))
    mock(prisma.notification.findMany).mockImplementation(async ({ where }: { where: Where }) =>
      rows
        .filter((row) => where.OR.some((clause) => Object.entries(clause).every(([key, value]) => row[key as keyof Row] === value)))
        .map((row) => ({ ...row, title: 't', body: 'b', is_read: false, created_at: new Date() }))
    )
  }

  // The accountant is the one role still read through Prisma, so it pins this where clause.
  async function seenBy(htxCode: string) {
    signIn(htxCode, 'accountant')
    const { data } = await (await list()).json()
    return { ids: data.notifications.map((n: { id: string }) => n.id), unreadCount: data.unreadCount }
  }

  test('an n8n SYSTEM row with no HTX is visible to users of two different HTXs', async () => {
    store([notice('n8n', 'SYSTEM', null)])
    await expect(seenBy('TC')).resolves.toEqual({ ids: ['n8n'], unreadCount: 1 })
    await expect(seenBy('LB')).resolves.toEqual({ ids: ['n8n'], unreadCount: 1 })
  })

  test('an old journal withdrawal, SYSTEM with a sender and no HTX, is visible to nobody', async () => {
    store([notice('old-withdrawal', 'SYSTEM', null, 'farmer-1')])
    await expect(seenBy('TC')).resolves.toEqual({ ids: [], unreadCount: 0 })
    await expect(seenBy('LB')).resolves.toEqual({ ids: [], unreadCount: 0 })
  })

  test.each(['DISEASE_REPORT', 'HARVEST_APPROVED', 'JOURNAL_SUBMITTED', 'BROADCAST'])(
    'a %s row with neither recipient nor HTX is visible to nobody',
    async (type) => {
      store([notice('old', type, null)])
      await expect(seenBy('TC')).resolves.toEqual({ ids: [], unreadCount: 0 })
      await expect(seenBy('LB')).resolves.toEqual({ ids: [], unreadCount: 0 })
    }
  )

  test('a SYSTEM broadcast of one HTX is visible only inside that HTX', async () => {
    store([notice('withdrawn', 'SYSTEM', 'htx-tc')])
    await expect(seenBy('TC')).resolves.toEqual({ ids: ['withdrawn'], unreadCount: 1 })
    await expect(seenBy('LB')).resolves.toEqual({ ids: [], unreadCount: 0 })
  })
})

describe('what the live stream pushes to the bell', () => {
  type Row = { id: string; type: string; recipient_id: string | null; htx_profile_id: string | null; sender_id: string | null }
  const row = (id: string, htx_profile_id: string | null, type = 'SYSTEM'): Row => ({ id, type, recipient_id: null, htx_profile_id, sender_id: null })

  // Applies the real where clause to the rows; returns the ids the stream pushed after one event ('' when nothing was pushed).
  async function pushedTo(role: string, rows: Row[]) {
    mock(auth).mockResolvedValue({ user: { id: 'u1', role, htxCode: 'TC' } })
    mock(prisma.notification.findMany).mockImplementation(async ({ where }: { where: { OR: Record<string, unknown>[] } }) =>
      rows
        .filter((r) => where.OR.some((clause) => Object.entries(clause).every(([key, value]) => r[key as keyof Row] === value)))
        .map((r) => ({ ...r, title: 't', body: 'b', is_read: false, created_at: new Date() }))
    )
    const abort = new AbortController()
    const response = await stream(new Request('http://localhost/api/notifications/stream', { signal: abort.signal }), {})
    const reader = response.body!.getReader()
    try {
      await reader.read() // the "connected" event
      sseEmitter.emit(SSE_EVENTS.NEW_NOTIFICATION, { broadcast: true })
      const chunk = await Promise.race([reader.read(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 50))])
      return chunk && chunk.value ? (/"id":"([^"]+)"/.exec(new TextDecoder().decode(chunk.value))?.[1] ?? '') : ''
    } finally {
      abort.abort()
    }
  }

  test.each(['farmer', 'officer', 'manager'])('an n8n SYSTEM row with no recipient and no cooperative is not pushed to a %s', async (role) => {
    await expect(pushedTo(role, [row('n8n', null)])).resolves.toBe('')
  })

  test('a broadcast of another cooperative is not pushed, one of the own cooperative is', async () => {
    await expect(pushedTo('manager', [row('lb-all', 'htx-lb', 'ANNOUNCEMENT')])).resolves.toBe('')
    await expect(pushedTo('manager', [row('tc-all', 'htx-tc', 'ANNOUNCEMENT')])).resolves.toBe('tc-all')
  })

  test('the accountant keeps its current rule, like its list', async () => {
    await expect(pushedTo('accountant', [row('n8n', null)])).resolves.toBe('n8n')
  })
})

describe('writing broadcasts', () => {
  const repo = new PrismaNotificationRepository()
  const written = () => mock(prisma.notification.create).mock.calls[0][0].data
  beforeEach(() => mock(prisma.$transaction).mockImplementation((run: (tx: typeof prisma) => unknown) => run(prisma)))

  test.each([
    ['disease report', () => repo.broadcastDiseaseReport('Hộ A', 'Rỉ sắt', 'P1')],
    ['harvest approval', () => repo.broadcastHarvestApproved('P1', 'officer-1')],
  ])('a %s broadcast belongs to the HTX of the parcel', async (_name, send) => {
    mock(prisma.parcel.findUnique).mockResolvedValue({ household: { htx_profile_id: 'htx-lb' } })
    await send()
    expect(prisma.parcel.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { parcel_code: 'P1' } }))
    expect(written()).toMatchObject({ recipient_id: null, htx_profile_id: 'htx-lb' })
  })

  test('a broadcast for a parcel without an HTX stays unowned', async () => {
    mock(prisma.parcel.findUnique).mockResolvedValue({ household: { htx_profile_id: null } })
    await repo.broadcastDiseaseReport('Hộ A', 'Rỉ sắt', 'P1')
    expect(written().htx_profile_id).toBeNull()
  })

  test('a farmer journal submission broadcasts to the HTX of the parcel', async () => {
    mock(prisma.journalEntry.create).mockResolvedValue({ id: 'j1', parcel: {}, activities: [] })
    mock(prisma.parcel.findUnique).mockResolvedValue({
      parcel_code: 'P1',
      household_id: 'h1',
      household: { htx_profile_id: 'htx-lb' },
    })
    await new PrismaJournalRepository().create({
      parcel_id: 'p1',
      entry_date: new Date('2026-11-09'),
      activity_type: 'OTHER',
      performed_by: 'A',
      submitted_by_id: 'u1',
      submitted_role: 'FARMER',
      activities: [],
    })
    expect(written()).toMatchObject({ type: 'JOURNAL_SUBMITTED', htx_profile_id: 'htx-lb' })
  })

  test('a withdrawn journal of a household without an HTX writes no SYSTEM row, which every HTX would see', async () => {
    mock(prisma.journalEntry.findUnique).mockResolvedValue({
      submitted_role: 'FARMER',
      status: 'PENDING_APPROVAL',
      activity_type: 'OTHER',
      submitted_by_id: 'u1',
      parcel: { parcel_code: 'P1', household_id: 'h1', household: { htx_profile_id: null } },
    })
    await new PrismaJournalRepository().delete('j1')
    expect(prisma.journalEntry.delete).toHaveBeenCalled()
    expect(prisma.notification.create).not.toHaveBeenCalled()
  })

  test('a withdrawn farmer journal broadcasts to the HTX of the parcel', async () => {
    mock(prisma.journalEntry.findUnique).mockResolvedValue({
      submitted_role: 'FARMER',
      status: 'PENDING_APPROVAL',
      activity_type: 'OTHER',
      submitted_by_id: 'u1',
      parcel: { parcel_code: 'P1', household_id: 'h1', household: { htx_profile_id: 'htx-lb' } },
    })
    await new PrismaJournalRepository().delete('j1')
    expect(written()).toMatchObject({ type: 'SYSTEM', htx_profile_id: 'htx-lb' })
  })
})

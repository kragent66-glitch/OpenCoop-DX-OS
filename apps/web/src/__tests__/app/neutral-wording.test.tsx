// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom'
import FarmerProfilePage from '@/app/farmer/profile/page'
import FarmerBulletinPage, { metadata } from '@/app/farmer/bulletin/page'
import HtxProfilePage from '@/app/manager/profile/page'
import { ProfileForm } from '@/app/manager/profile/_components/ProfileForm'
import { GetHtxProfileUseCase } from '@/application/useCases/GetHtxProfileUseCase'

const findUnique = jest.fn()
jest.mock('@/lib/auth/core-token', () => ({ getCoreToken: jest.fn() }))
jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'u1', name: 'A', htxCode: 'XX' } }) }))
jest.mock('@/lib/api/tenant', () => ({ requireTenant: jest.fn().mockResolvedValue({ htxCode: 'XX' }) }))
jest.mock('next/navigation', () => ({
  redirect: jest.fn(),
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
  usePathname: () => '/manager/profile',
  useSearchParams: () => new URLSearchParams(),
}))
jest.mock('@/infrastructure/db/prisma.client', () => ({
  prisma: {
    household: { findFirst: jest.fn().mockResolvedValue({ id: 'h1', name: 'Hộ A', phone: '09', parcels: [] }), count: jest.fn().mockResolvedValue(0) },
    parcel: { findMany: jest.fn().mockResolvedValue([]) },
    htxProfile: { findUnique: (a: unknown) => findUnique(a) },
  },
}))
jest.mock('@/infrastructure/db/repositories/PrismaHtxProfileRepository', () => ({ PrismaHtxProfileRepository: jest.fn() }))
jest.mock('@/application/useCases/GetHtxProfileUseCase', () => ({ GetHtxProfileUseCase: jest.fn() }))
jest.mock('@/infrastructure/core/gateway-bulletin-reader', () => ({
  GatewayBulletinReader: jest.fn().mockImplementation(() => ({ getAllLatestBulletins: async () => [] })),
}))
jest.mock('@/components/features/telegram/TelegramLinkCard', () => ({ TelegramLinkCard: () => null }))
jest.mock('@/components/features/farmer-web/SignOutButton', () => ({ SignOutButton: () => null }))
jest.mock('@/components/features/zalo/FarmerZaloOptOut', () => ({ FarmerZaloOptOut: () => null }))
jest.mock('@/components/features/certificates/PublicNamesSetting', () => ({ PublicNamesSetting: () => null }))
jest.mock('@/app/manager/profile/_components/TrainingConsentSwitch', () => ({ TrainingConsentSwitch: () => <p>training consent</p> }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const text = (container: HTMLElement) => container.textContent?.toLowerCase() ?? ''

describe('farmer profile', () => {
  test('a cooperative without tea-core sees no tea wording and no parcel block', async () => {
    findUnique.mockResolvedValue({ name: 'HTX Tôm', enabled_packs: [] })
    const { container } = render(await FarmerProfilePage())
    expect(text(container)).not.toContain('chè')
    expect(screen.queryByRole('region', { name: /Thửa/ })).not.toBeInTheDocument()
    expect(screen.getByText('Thông tin cá nhân và bảo mật tài khoản')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Bảo mật' })).toBeInTheDocument()
  })

  test('a cooperative with tea-core keeps the tea wording and its parcels', async () => {
    findUnique.mockResolvedValue({ name: 'HTX', enabled_packs: ['tea-core'] })
    render(await FarmerProfilePage())
    expect(screen.getByText('Thông tin cá nhân, thửa chè và bảo mật tài khoản')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Thửa chè của tôi' })).toBeInTheDocument()
    expect(screen.getByText('Thửa chè')).toBeInTheDocument()
  })
})

describe('farmer bulletin', () => {
  test('a cooperative without tea-core gets a neutral subtitle', async () => {
    findUnique.mockResolvedValue({ enabled_packs: [] })
    const { container } = render(await FarmerBulletinPage())
    expect(text(container)).not.toContain('chè')
  })

  test.each([[{ enabled_packs: ['tea-core'] }], [null]])('with tea-core, or when the packs cannot be read (%j), the subtitle is unchanged', async row => {
    findUnique.mockResolvedValue(row)
    const { container } = render(await FarmerBulletinPage())
    expect(text(container)).toContain('canh tác chè')
  })

  test('the static metadata is neutral', () => {
    expect(metadata.description).not.toMatch(/chè/i)
  })

  test('an error reading the packs does not break the page', async () => {
    findUnique.mockRejectedValue(new Error('db'))
    const { container } = render(await FarmerBulletinPage())
    expect(text(container)).toContain('canh tác chè')
  })
})

describe('manager cooperative profile', () => {
  const profile = (enabledPacks: string[]) => ({
    id: 'p1', htx_code: 'XX', name: 'HTX Tôm', address: 'Cà Mau', contact_phone: null, contact_email: null,
    crop_types: [], season_label: null, total_area_ha: 0, enabledPacks,
  })
  const openCropField = (enabledPacks: string[]) => {
    render(<ProfileForm initialData={profile(enabledPacks)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sửa' }))
    return screen.getByLabelText('Loại cây trồng') as HTMLInputElement
  }

  test('the crop placeholder names no tea for a cooperative without tea-core', () => {
    expect(openCropField([]).placeholder).not.toMatch(/chè/i)
  })

  test('the crop placeholder is unchanged with tea-core', () => {
    expect(openCropField(['tea-core']).placeholder).toBe('VD: Chè Trung du, Chè LDP1, Chè Kim Tuyên')
  })

  test.each([[[], false], [['tea-core'], true]] as const)('the disease-model consent switch with packs %j shows: %s', async (packs, shown) => {
    ;(GetHtxProfileUseCase as jest.Mock).mockImplementation(() => ({ execute: jest.fn().mockResolvedValue(profile([...packs])) }))
    render(await HtxProfilePage())
    expect(screen.queryByText('training consent') !== null).toBe(shown)
  })
})

describe('manager profile when the profile cannot be read', () => {
  test('a gateway failure is an error for the error boundary, not the empty "no profile" page', async () => {
    const { CoreUnavailableError } = jest.requireActual('@/domain/errors')
    ;(GetHtxProfileUseCase as jest.Mock).mockImplementation(() => ({ execute: jest.fn().mockRejectedValue(new CoreUnavailableError()) }))
    await expect(HtxProfilePage()).rejects.toBeInstanceOf(CoreUnavailableError)
  })

  test('a cooperative with no profile row still renders the empty state', async () => {
    const { NotFoundError } = jest.requireActual('@/domain/errors')
    ;(GetHtxProfileUseCase as jest.Mock).mockImplementation(() => ({ execute: jest.fn().mockRejectedValue(new NotFoundError('x')) }))
    render(await HtxProfilePage())
    expect(screen.getByText('Chưa có hồ sơ')).toBeInTheDocument()
  })
})

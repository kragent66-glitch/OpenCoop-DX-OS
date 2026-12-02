// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { menuFor, type Role } from '@/lib/navigation/role-menus'
import { toNavItems } from '@/lib/navigation/nav-items'

type Pinned = { label: string; href: string; group: string; icon: string; hidden?: true }
const e = (label: string, href: string, group: string, icon: string, hidden?: true): Pinned =>
  hidden ? { label, href, group, icon, hidden } : { label, href, group, icon }

// Copied from the four role layouts as they were before the menus moved to one source (R1).
const PINNED: Record<Role, Pinned[]> = {
  manager: [
    e('Tổng quan', '/manager/dashboard', 'Vận hành', 'Home'),
    e('Lịch thu hái', '/manager/schedule', 'Vận hành', 'Calendar'),
    e('Duyệt nhật ký', '/manager/journal-approve', 'Vận hành', 'CheckSquare'),
    e('Vùng trồng', '/manager/farm-zones', 'Vận hành', 'Sprout'),
    e('Danh mục thuốc', '/manager/pesticides', 'Vận hành', 'FlaskConical'),
    e('Giá thu mua', '/manager/leaf-prices', 'Vận hành', 'Banknote'),
    e('Phiếu cân', '/manager/leaf-tickets', 'Vận hành', 'Receipt'),
    e('Vật tư', '/manager/inputs', 'Vận hành', 'Boxes'),
    e('Quyết toán', '/manager/settlements', 'Vận hành', 'Wallet'),
    e('Bán hàng', '/manager/sales', 'Vận hành', 'ShoppingCart'),
    e('Báo cáo vụ/năm', '/manager/reports', 'Vận hành', 'FileText'),
    e('Xưởng sao sấy', '/manager/processing', 'Vận hành', 'Flame'),
    e('Chứng nhận', '/manager/certificates', 'Vận hành', 'Award'),
    e('Lô hàng', '/manager/lots', 'Vận hành', 'Package'),
    e('Quản lý thành viên', '/manager/members', 'Quản trị', 'Users'),
    e('Nông hộ', '/manager/households', 'Quản trị', 'Users'),
    e('Bản đồ đối tác', '/manager/partner-map', 'Quản trị', 'Map'),
    e('Hồ sơ HTX', '/manager/profile', 'Quản trị', 'Landmark'),
    e('Bản tin', '/manager/bulletin', 'Quản trị', 'Newspaper'),
    e('Thông báo', '/manager/notifications', 'Quản trị', 'Bell'),
    e('Thông báo Zalo', '/manager/zalo', 'Quản trị', 'MessageSquare'),
    e('Chatbot', '/manager/chat', 'Ứng dụng', 'MessageCircle'),
    e('Hội thoại khách', '/manager/conversations', 'Ứng dụng', 'MessageSquare'),
    e('Việc của tôi', '/manager/tasks', 'Ứng dụng', 'ListChecks'),
    e('Đề xuất AI', '/manager/ai', 'Ứng dụng', 'Sparkles'),
    e('Kho ứng dụng', '/manager/app-store', 'Ứng dụng', 'Store'),
  ],
  officer: [
    e('Tổng quan', '/officer/dashboard', 'Vận hành', 'Home'),
    e('Lịch thu hái', '/officer/schedule', 'Vận hành', 'Calendar'),
    e('Bản đồ', '/officer/farm-zones', 'Vận hành', 'Map'),
    e('Nông hộ', '/officer/households', 'Vận hành', 'Users'),
    e('Nhật ký', '/officer/journal', 'Vận hành', 'FileText'),
    e('Xưởng sao sấy', '/officer/processing', 'Vận hành', 'Flame'),
    e('Chứng nhận', '/officer/certificates', 'Vận hành', 'Award'),
    e('Lô hàng', '/officer/lots', 'Vận hành', 'PackageCheck'),
    e('Nhật ký bệnh', '/officer/diseases', 'Vận hành', 'Stethoscope'),
    e('Danh mục thuốc', '/officer/pesticides', 'Vận hành', 'FlaskConical'),
    e('Tài liệu', '/officer/documents', 'Tài nguyên', 'FolderOpen'),
    e('Chatbot', '/officer/chat', 'Tài nguyên', 'MessageCircle'),
    e('Đề xuất AI', '/officer/ai', 'Tài nguyên', 'Sparkles'),
    e('Hội thoại khách', '/officer/conversations', 'Ứng dụng', 'MessageSquare'),
    e('Việc của tôi', '/officer/tasks', 'Ứng dụng', 'ListChecks'),
    e('Thông báo', '/officer/notifications', 'Cá nhân', 'Bell'),
    e('Tài khoản', '/officer/profile', 'Cá nhân', 'User'),
  ],
  farmer: [
    e('Tổng quan', '/farmer/dashboard', 'Canh tác', 'Home'),
    e('Lịch thu hái', '/farmer/schedule', 'Canh tác', 'Calendar'),
    e('Nhật ký', '/farmer/journal', 'Canh tác', 'FileText'),
    e('Sổ tiền', '/farmer/ledger', 'Canh tác', 'Wallet'),
    e('Chẩn đoán', '/farmer/diagnosis', 'Canh tác', 'ShieldCheck'),
    e('Cẩm nang', '/farmer/handbook', 'Hỗ trợ', 'BookOpen'),
    e('Bản tin', '/farmer/bulletin', 'Hỗ trợ', 'Newspaper'),
    e('Thông báo', '/farmer/notifications', 'Cá nhân', 'Bell'),
    e('Tài khoản', '/farmer/profile', 'Cá nhân', 'User', true),
  ],
  accountant: [
    e('Tổng quan', '/accountant/dashboard', 'Vận hành', 'Home'),
    e('Bàn cân', '/accountant/weighing', 'Vận hành', 'Scale'),
    e('Phiếu cân', '/accountant/leaf-tickets', 'Vận hành', 'Receipt'),
    e('Vật tư', '/accountant/inputs', 'Vận hành', 'Boxes'),
    e('Quyết toán', '/accountant/settlements', 'Vận hành', 'Wallet'),
    e('Đề xuất AI', '/accountant/ai', 'Vận hành', 'Sparkles'),
    e('Bán hàng', '/accountant/sales', 'Vận hành', 'ShoppingCart'),
    e('Báo cáo vụ/năm', '/accountant/reports', 'Vận hành', 'FileText'),
    e('Chatbot', '/accountant/chat', 'Vận hành', 'MessageCircle'),
    e('Thông báo', '/accountant/notifications', 'Cá nhân', 'Bell'),
    e('Tài khoản', '/accountant/profile', 'Cá nhân', 'User'),
  ],
}

const ROLES: Role[] = ['manager', 'officer', 'farmer', 'accountant']

describe('menuFor with the tea pack', () => {
  test.each(ROLES)('%s menu equals the pre-move menu entry by entry', (role) => {
    const menu = menuFor(role, ['tea-core']).map(({ pack: _pack, ...entry }) => entry)
    expect(menu).toEqual(PINNED[role])
  })
})

const labels = (role: Role, packs: string[]) => menuFor(role, packs).map((entry) => entry.label)

describe('menuFor without a pack', () => {
  test('manager keeps the core entries only', () => {
    expect(labels('manager', [])).toEqual(['Tổng quan', 'Quản lý thành viên', 'Nông hộ', 'Hồ sơ HTX', 'Bản tin', 'Thông báo', 'Chatbot', 'Hội thoại khách', 'Việc của tôi', 'Đề xuất AI', 'Kho ứng dụng'])
  })
  test('officer keeps the core entries only', () => {
    expect(labels('officer', [])).toEqual(['Tổng quan', 'Nông hộ', 'Tài liệu', 'Chatbot', 'Đề xuất AI', 'Hội thoại khách', 'Việc của tôi', 'Thông báo', 'Tài khoản'])
  })
  test('Đề xuất AI is in the accountant menu and not in the farmer menu', () => {
    expect(labels('farmer', ['tea-core'])).not.toContain('Đề xuất AI')
    expect(labels('accountant', [])).toContain('Đề xuất AI')
  })
  test('farmer keeps the core entries only', () => {
    expect(labels('farmer', [])).toEqual(['Tổng quan', 'Bản tin', 'Thông báo', 'Tài khoản'])
  })
  test('accountant keeps the core entries only', () => {
    expect(labels('accountant', [])).toEqual(['Tổng quan', 'Đề xuất AI', 'Chatbot', 'Thông báo', 'Tài khoản'])
  })
  test.each(ROLES)('%s menu has no tea word in any label or path', (role) => {
    for (const entry of menuFor(role, [])) {
      expect(`${entry.label} ${entry.href}`).not.toMatch(/chè|\bche\b|leaf|tea/i)
    }
  })
  test.each(ROLES)('%s tea entries all carry the tea pack mark', (role) => {
    const tea = menuFor(role, ['tea-core']).filter((entry) => !menuFor(role, []).some((core) => core.href === entry.href))
    expect(tea.length).toBeGreaterThan(0)
    for (const entry of tea) expect(entry.pack).toBe('tea-core')
  })
})

describe('icons and badges', () => {
  test.each(ROLES)('every icon name of the %s menu has an icon in the shell map', (role) => {
    for (const entry of menuFor(role, ['tea-core'])) {
      const [item] = toNavItems([entry])
      expect({ href: entry.href, icon: (item.icon as { type: unknown }).type }).toEqual({ href: entry.href, icon: expect.anything() })
      expect(typeof (item.icon as { type: unknown }).type).not.toBe('undefined')
      expect(entry.icon).toBeDefined()
    }
  })

  test.each([[['tea-core']], [[]]])('farmer badges stay on the same entries (packs %j)', (packs) => {
    const items = toNavItems(menuFor('farmer', packs), { '/farmer/journal': 3, '/farmer/diagnosis': 2, '/farmer/notifications': 5, '/farmer/profile': 0 })
    const badges = Object.fromEntries(items.filter((i) => i.badge != null).map((i) => [i.href, i.badge]))
    expect(badges).toEqual(packs.length ? { '/farmer/journal': 3, '/farmer/diagnosis': 2, '/farmer/notifications': 5 } : { '/farmer/notifications': 5 })
  })
})

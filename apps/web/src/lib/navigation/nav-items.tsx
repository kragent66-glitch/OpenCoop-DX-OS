// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { createElement } from 'react'
import {
  Award, Banknote, Bell, BookOpen, Boxes, Calendar, CheckSquare, FileText, Flame, FlaskConical, FolderOpen, Home, Landmark,
  ListChecks, Map, MessageCircle, MessageSquare, Newspaper, Package, PackageCheck, Receipt, Scale, ShieldCheck, ShoppingCart, Sparkles,
  Sprout, Stethoscope, Store, User, Users, Wallet, type LucideIcon,
} from 'lucide-react'
import type { NavItem } from '@/components/layout/Sidebar/Sidebar'
import type { MenuEntry } from './role-menus'

const ICONS: Record<string, LucideIcon> = {
  Award, Banknote, Bell, BookOpen, Boxes, Calendar, CheckSquare, FileText, Flame, FlaskConical, FolderOpen, Home, Landmark,
  ListChecks, Map, MessageCircle, MessageSquare, Newspaper, Package, PackageCheck, Receipt, Scale, ShieldCheck, ShoppingCart, Sparkles,
  Sprout, Stethoscope, Store, User, Users, Wallet,
}

/** Menu entries as shell items: the icon name becomes an icon, and `badges` (by href) attaches the counts a layout computed. */
export function toNavItems(entries: MenuEntry[], badges: Record<string, number> = {}): NavItem[] {
  return entries.map(({ label, href, group, icon, hidden, pack }) => ({
    label,
    href,
    group,
    hidden,
    pack,
    icon: createElement(ICONS[icon ?? 'Home'], { size: 20 }),
    badge: badges[href] || undefined,
  }))
}

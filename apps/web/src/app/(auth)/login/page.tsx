// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { Layers, Leaf, QrCode, Sprout } from 'lucide-react'
import { ThemeToggle } from '@/components/ui/ThemeToggle'
import { BRAND_NAME } from '@/lib/brand'
import { LoginForm } from './_components/login-form'
import styles from './login-page.module.css'

export const metadata: Metadata = {
  title: 'Đăng nhập',
  description: 'Truy cập không gian làm việc của hợp tác xã chè.',
}

export default function LoginPage() {
  return (
    <div className={styles.login} data-testid="auth-shell">
      <header className={styles.loginHeader}>
        <Link href="/" className={styles.wordmark} aria-label={`Trang chủ ${BRAND_NAME}`}>
          <span className={styles.mark}><Leaf aria-hidden="true" /></span>
          <span><strong>{BRAND_NAME}</strong><small>Nền tảng quản trị ngành chè</small></span>
        </Link>
        <ThemeToggle className={styles.themeButton} />
      </header>

      <div className={styles.loginLayout}>
        <aside className={styles.intro} data-testid="auth-side">
          <p className={styles.tag}><Leaf size={16} aria-hidden="true" />Chuyển đổi số ngành chè</p>
          <h2>Hệ điều hành số<br />cho <em>hợp tác xã chè</em></h2>
          <p className={styles.lead}>Quản lý canh tác, truy xuất nguồn gốc và số hóa quy trình sản xuất trên một nền tảng thống nhất, hiện đại và an toàn.</p>
          <ul className={styles.features}>
            <li><Sprout aria-hidden="true" />Quản lý<br />canh tác</li>
            <li><QrCode aria-hidden="true" />Truy xuất<br />nguồn gốc</li>
            <li><Layers aria-hidden="true" />Số hóa<br />quy trình</li>
          </ul>
        </aside>

        <main className={styles.loginPanel} data-testid="auth-panel">
          <h1>Đăng nhập <Sprout aria-hidden="true" /></h1>
          <p className={styles.description}>Truy cập {BRAND_NAME} để quản lý sản xuất, truy xuất và vận hành hợp tác xã chè.</p>
          <Suspense fallback={<p>Đang tải…</p>}>
            <LoginForm />
          </Suspense>
        </main>
      </div>
    </div>
  )
}

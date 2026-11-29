// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BookOpen, LockKeyhole, LogIn, UserRound } from 'lucide-react'
import { signIn } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui'
import { Modal } from '@/components/ui/Modal'
import styles from '../login-page.module.css'
import { getAuthErrorMessage, isAccountLocked } from '@/lib/auth-validation'

/** Only the Mini App entry may ask to come back to a page after sign-in; anything else goes to the role home. */
export function safeCallbackUrl(value: string | null | undefined): string {
  return value && /^\/telegram\/open(\?[A-Za-z0-9/_\-?=&%.]*)?$/.test(value) ? value : '/'
}

export function LoginForm() {
  const [isLoading, setIsLoading] = useState(false)
  const [username, setUsername] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const searchParams = useSearchParams()
  const errorCode = searchParams?.get('error') ?? null

  const errorMessage = getAuthErrorMessage(errorCode)
  const isLocked = isAccountLocked(errorCode)

  const handleLogin = async () => {
    setIsLoading(true)
    // The name only pre-fills Keycloak's form; the password is typed there and never reaches this app.
    const name = username.trim()
    await signIn('keycloak', { callbackUrl: safeCallbackUrl(searchParams?.get('callbackUrl')) }, name ? { login_hint: name } : undefined)
  }

  return (
    <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void handleLogin() }}>
      {errorMessage && (
        <div
          className={`${styles.errorBanner} ${isLocked ? styles.errorBannerLocked : ''}`}
          role="alert"
          data-testid={`error-${errorCode}`}
        >
          <span>{errorMessage}</span>
          {isLocked && (
            <span data-testid="locked-recovery-note">Quên mã PIN? Hãy liên hệ cán bộ HTX để được đặt lại.</span>
          )}
        </div>
      )}

      <label className={styles.field}>
        Tên đăng nhập
        <span className={styles.control}>
          <UserRound size={19} aria-hidden="true" />
          <input type="text" name="username" autoComplete="username" placeholder="Nhập tên đăng nhập" value={username} onChange={(event) => setUsername(event.target.value)} />
        </span>
      </label>

      <div className={styles.field}>
        <span>Mật khẩu</span>
        <p className={styles.passwordNote}>
          <LockKeyhole size={20} aria-hidden="true" />Nhập ở bước xác thực Keycloak
        </p>
      </div>
      <div className={styles.accountActions}>
        <Link href="/register" className={styles.authLink} data-testid="register-link">Đăng ký ngay</Link>
        <details className={styles.recovery}>
          <summary>Quên mật khẩu?</summary>
          <p data-testid="forgot-pin-note">Quên mã PIN? Hãy liên hệ cán bộ HTX để được đặt lại.</p>
        </details>
      </div>

      <Button
        type="button"
        onClick={handleLogin}
        className={styles.submitButton}
        isLoading={isLoading}
        data-testid="keycloak-login-btn"
      >
        <span className={styles.submitLabel}><LogIn size={21} aria-hidden="true" />Đăng nhập</span>
      </Button>

      <button type="button" className={styles.guideButton} onClick={() => setGuideOpen(true)}>
        <BookOpen size={21} aria-hidden="true" /> Xem hướng dẫn sử dụng
      </button>
      <Modal isOpen={guideOpen} onClose={() => setGuideOpen(false)} title="Hướng dẫn đăng nhập">
        <ol className={styles.instructions}>
          <li>Nhập tên đăng nhập do HTX cấp và chọn “Đăng nhập”.</li>
          <li>Nhập mật khẩu tại màn hình xác thực của HTX để vào khu vực làm việc.</li>
          <li>Nếu quên mã PIN hoặc tài khoản bị khóa, hãy liên hệ cán bộ HTX để được hỗ trợ.</li>
        </ol>
      </Modal>
    </form>
  )
}

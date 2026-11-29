// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BookOpen, ChartNoAxesColumnIncreasing, CircleHelp, Leaf, LogIn, QrCode, ScanLine, Sprout } from 'lucide-react'
import { BRAND_NAME } from '@/lib/brand'
import { Modal } from '@/components/ui/Modal'
import { ThemeToggle } from '@/components/ui/ThemeToggle'
import { LotCodeForm } from './_components/lot-code-form'
import styles from './home.module.css'

// Public home page. Signed-in users never see it: the middleware sends them to their dashboard.
export default function HomePage() {
  const [panel, setPanel] = useState<'help' | 'guide' | null>(null)

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.brandIcon}><Leaf aria-hidden="true" /></span>
          <div>
            <strong className={styles.wordmark}>{BRAND_NAME}</strong>
            <small>Nền tảng quản trị ngành chè</small>
          </div>
        </div>
        <div className={styles.tools}>
          <ThemeToggle />
          <button className={styles.help} onClick={() => setPanel('help')}>
            <CircleHelp size={18} aria-hidden="true" /> Trợ giúp
          </button>
        </div>
      </header>

      <main className={styles.main}>
        <section className={styles.intro}>
          <p className={styles.eyebrow}><Leaf size={17} aria-hidden="true" /> Chuyển đổi số ngành chè</p>
          <h1 className={styles.title}>{BRAND_NAME}</h1>
          <p className={styles.lead}>
            Hệ điều hành số cho hợp tác xã chè: nhật ký canh tác, chẩn đoán bệnh lá chè, quản lý lứa hái và truy
            xuất nguồn gốc bằng mã QR.
          </p>
          <ul className={styles.features}>
            <li><Sprout aria-hidden="true" /><span>Quản lý<br />canh tác</span></li>
            <li><QrCode aria-hidden="true" /><span>Truy xuất<br />nguồn gốc</span></li>
            <li><ChartNoAxesColumnIncreasing aria-hidden="true" /><span>Số hóa<br />quy trình</span></li>
          </ul>
          <div className={styles.actions}>
            <Link href="/login" className={styles.signIn}>
              <LogIn size={22} aria-hidden="true" /> Đăng nhập
            </Link>
            <button className={styles.guide} onClick={() => setPanel('guide')}>
              <BookOpen size={22} aria-hidden="true" /> Xem hướng dẫn
            </button>
          </div>
        </section>

        <section className={styles.lookup} aria-labelledby="lot-lookup-title">
          <div className={styles.lookupHead}>
            <span className={styles.scan}><ScanLine aria-hidden="true" /></span>
            <div>
              <h2 id="lot-lookup-title">Tra cứu nguồn gốc lô chè</h2>
              <p>Nhập mã lô hàng để tra cứu thông tin chi tiết và hành trình sản xuất.</p>
            </div>
          </div>
          <LotCodeForm />
        </section>
      </main>
      <Modal isOpen={panel !== null} onClose={() => setPanel(null)} title={panel === 'guide' ? 'Hướng dẫn sử dụng' : 'Trợ giúp'}>
        {panel === 'guide' ? (
          <ol className={styles.instructions}>
            <li>Tìm mã lô trên bao bì hoặc bên dưới mã QR.</li>
            <li>Nhập mã vào ô “Mã lô hàng” rồi chọn “Tra cứu” để xem nguồn gốc lô chè.</li>
            <li>Nếu là thành viên HTX, chọn “Đăng nhập” để mở khu vực làm việc của mình.</li>
          </ol>
        ) : (
          <div className={styles.answers}>
            <h3>Có cần đăng nhập để tra lô?</h3>
            <p>Anh chị có thể tra lô ngay tại trang này bằng mã in trên bao bì.</p>
            <h3>Nếu không tìm thấy lô chè?</h3>
            <p>Kiểm tra lại mã, kể cả dấu gạch nối. Nếu mã vẫn chưa có kết quả, hãy liên hệ HTX ghi trên bao bì.</p>
          </div>
        )}
      </Modal>
    </div>
  )
}

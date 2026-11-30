// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

import React from 'react'
import Link from 'next/link'
import { AiNote } from '@/components/ui/AiNote'
import { BulletinCard } from '@/components/features/bulletin/BulletinCard'
import { WeatherSection } from '@/components/features/bulletin/WeatherSection'
import { ListenBulletinButton } from '@/components/features/bulletin/ListenBulletinButton'
import { CoreGatewayClient } from '@/infrastructure/core/core-gateway.client'
import { GatewayBulletinReader } from '@/infrastructure/core/gateway-bulletin-reader'
import { ArrowRight, ChevronUp, Layers, Leaf, Sprout, CloudSun } from 'lucide-react'
import layout from '@/components/layout/AppShell/manager-page.module.css'
import styles from './page.module.css'

export const dynamic = 'force-dynamic'

const categories = [
  { key: 'all', label: 'Tất cả', Icon: Leaf },
  { key: 'market', label: 'Thị trường', Icon: Sprout },
  { key: 'weather', label: 'Thời tiết', Icon: CloudSun },
  { key: 'technical', label: 'Kỹ thuật', Icon: Layers },
]

function timeAgo(date: Date): string {
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  const hours = Math.floor(diff / (1000 * 60 * 60))
  if (hours < 1) return 'Vừa xong'
  if (hours < 24) return `${hours} giờ trước`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Hôm qua'
  return `${days} ngày trước`
}

interface ManagerBulletinPageProps {
  searchParams?: {
    view?: string
    category?: string
  }
}

/**
 * Strip LLM thinking blocks (e.g. <think>...</think>) from AI-generated text.
 * Qwen 3 and similar reasoning models emit these traces in responses.
 */
function stripThinkingBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*/gi, '') // unclosed thinking block
    .trim()
}

export default async function ManagerBulletinPage({ searchParams }: ManagerBulletinPageProps) {
  const isViewAll = searchParams?.view === 'all'
  const selectedCategory = searchParams?.category || 'all'

  // Load bulletins from DB with dynamic take: published, and the cooperative's own or shared rows
  // Hasura keeps to the published rows of the cooperative in the token and the shared ones.
  const dbBulletins = await new GatewayBulletinReader(new CoreGatewayClient('manager')).findRecent(isViewAll ? 50 : 10)

  // Map DB bulletins to the BulletinCard format, filter out empty ones
  const realBulletins = dbBulletins.map((b) => {
    const sourcesArr = Array.isArray(b.sources_json) ? b.sources_json : []
    const cleanSummary = stripThinkingBlocks(b.bulletin_vi)
    return {
      id: b.id,
      category: 'market' as const,
      headline: b.commodity,
      summary: cleanSummary,
      date: timeAgo(b.created_at),
      sourceCount: sourcesArr.length,
    }
  }).filter(b => b.summary.length > 0)

  const rawBulletins = realBulletins

  // Filter by category if selected
  const bulletins = selectedCategory === 'all' 
    ? rawBulletins 
    : rawBulletins.filter(b => b.category === selectedCategory)

  const makeCategoryUrl = (cat: string) => {
    const params = new URLSearchParams()
    if (isViewAll) params.set('view', 'all')
    if (cat !== 'all') params.set('category', cat)
    const qs = params.toString()
    return qs ? `/manager/bulletin?${qs}` : '/manager/bulletin'
  }

  const toggleViewAllUrl = (() => {
    const params = new URLSearchParams()
    if (!isViewAll) params.set('view', 'all')
    if (selectedCategory !== 'all') params.set('category', selectedCategory)
    const qs = params.toString()
    return qs ? `/manager/bulletin?${qs}` : '/manager/bulletin'
  })()

  return (
    <div className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <span className={layout.heroIcon} aria-hidden="true"><Leaf /></span>
        <div className={layout.heroText}>
          <span className={styles.eyebrow}>BẢN TIN NÔNG NGHIỆP SỐ</span>
          <h1>Thông tin có nguồn, dễ hiểu</h1>
          <p>Cập nhật thị trường, thời tiết và kỹ thuật liên quan vùng trồng HTX.</p>
        </div>
        <div className={layout.heroActions}>
          <ListenBulletinButton managerView bulletinTexts={bulletins.map(b => `${b.headline}. ${b.summary}`)} />
        </div>
      </header>

      <WeatherSection managerView />

      <section className={styles.news} aria-labelledby="bulletin-heading">
        <div className={styles.sectionHead}>
          <h2 id="bulletin-heading">{isViewAll ? 'Tất cả bản tin' : 'Bản tin gần đây'}</h2>
          <div className={styles.listActions}>
            <span>{bulletins.length} bản tin</span>
            <span aria-hidden="true">·</span>
            <Link href={toggleViewAllUrl} aria-label={isViewAll ? 'Thu gọn danh sách bản tin' : 'Xem tất cả bản tin'}>
              {isViewAll ? <>Thu gọn <ChevronUp size={15} /></> : <>Xem tất cả <ArrowRight size={15} /></>}
            </Link>
          </div>
        </div>
        <nav className={styles.filters} aria-label="Danh mục bản tin">
          {categories.map(({ key, label, Icon }) => (
            <Link key={key} href={makeCategoryUrl(key)} aria-current={selectedCategory === key ? 'page' : undefined}>
              <Icon size={16} aria-hidden="true" />{label}
            </Link>
          ))}
        </nav>
        {bulletins.length === 0 ? (
          <p className={`${layout.panel} ${styles.empty}`}>
            {selectedCategory === 'all' ? 'Chưa có bản tin nào' : 'Không có bản tin nào trong danh mục này.'}
          </p>
        ) : bulletins.map(b => <BulletinCard key={b.id} managerView {...b} />)}
      </section>
      <div className={styles.note}>
        <AiNote message="Nội dung do AI tổng hợp từ nguồn được duyệt, không phải khuyến nghị sản xuất hoặc đầu tư." />
      </div>
    </div>
  )
}

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import React, { useEffect, useState } from 'react'
import { EmptyState, Panel } from '@/components/ui'
import { Bell, CircleAlert, CircleCheck, Cloud, CloudRain, CloudSun, Droplets, MapPin, Megaphone, Sun, Wind } from 'lucide-react'
import { WeatherIcon } from '@/components/features/bulletin/WeatherSection'
import type { NotificationDTO } from '@/application/notification/get-notifications-usecase'
import type { WeatherDay, WeatherDetail } from '@/infrastructure/external/open-meteo-detail'
import { weatherCodeToCondition } from '@/infrastructure/external/open-meteo-adapter'
import layout from './dashboard.module.css'

type LiveForecast = { area?: string; data?: { weather: Pick<WeatherDetail, 'current' | 'daily'> }[] }

const dayLabel = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit' })
const rainLabel = (mm?: number | null) => mm == null ? '—' : `${mm.toLocaleString('vi-VN')} mm`

async function load<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url)
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

/** The newest notices and the coming days' weather where the parcels are; the links stay in the role's own area (the accountant has no bulletin). */
export function NoticesAndWeather({ role = 'manager' }: { role?: 'manager' | 'officer' | 'farmer' | 'accountant' }) {
  const [notices, setNotices] = useState<NotificationDTO[] | null>()
  const [forecast, setForecast] = useState<LiveForecast | null>()
  const weather = forecast?.data?.[0]?.weather
  const days = weather?.daily.slice(0, 5) ?? []
  const [today, ...followingDays] = days
  const current = weather?.current

  useEffect(() => {
    void load<{ data?: { notifications?: NotificationDTO[] } }>('/api/notifications?limit=4').then((json) => {
      setNotices(json === null ? null : json.data?.notifications ?? [])
    })
    void load<LiveForecast>('/api/weather/live').then(setForecast)
  }, [])

  return (
    <div className={layout.overviewPanels}>
      <Panel title="Bản tin & thông báo" icon={<Megaphone />} href={`/${role}/notifications`} className={layout.newsPanel}>
        {notices === undefined ? (
          <p role="status" className={layout.loading}>Đang tải thông báo…</p>
        ) : notices === null ? (
          <EmptyState icon={<Bell />} title="Chưa tải được thông báo" />
        ) : notices.length === 0 ? (
          <EmptyState icon={<Bell />} title="Chưa có thông báo" />
        ) : (
          <ul className={layout.noticeList}>
            {notices.map((notice) => {
              const Icon = notice.tone === 'amber' ? CircleAlert : notice.tone === 'green' ? CircleCheck : Bell
              return (
                <li key={notice.id} className={layout.noticeItem}>
                  <span className={layout.noticeIcon} data-tone={notice.tone}><Icon size={17} aria-hidden="true" /></span>
                  <div className={layout.noticeCopy}><strong>{notice.title}</strong><p>{notice.detail}</p></div>
                  <time dateTime={notice.created_at}>{new Date(notice.created_at).toLocaleDateString('vi-VN')}</time>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Thời tiết vùng trồng" icon={<CloudSun />} href={role === 'accountant' ? undefined : `/${role}/bulletin`} linkLabel="Chi tiết" className={layout.weatherPanel}>
        {forecast?.area && <p className={layout.weatherArea}><MapPin size={15} aria-hidden="true" />{forecast.area}</p>}
        {forecast === undefined ? (
          <p role="status" className={layout.loading}>Đang tải thời tiết…</p>
        ) : !today ? (
          <EmptyState icon={<CloudRain />} title={forecast === null ? 'Chưa lấy được dự báo thời tiết' : 'Chưa có dự báo thời tiết'} />
        ) : (
          <div className={layout.forecast}>
            <div className={layout.weatherSummary}>
              <div className={layout.weatherDay}>
                {today.code === 1 || today.code === 2 ? (
                  <span className={layout.partlyCloudy} aria-hidden="true"><Sun /><Cloud /></span>
                ) : <WeatherIcon code={today.code} size={48} />}
                <div>
                  <p>{weatherCodeToCondition(today.code)} <time dateTime={today.date}>{dayLabel(today.date)}</time></p>
                  <strong>{Math.round(today.min)}–{Math.round(today.max)}°C</strong>
                </div>
              </div>
              <dl className={layout.weatherReadings}>
                <div><dt><Droplets />Độ ẩm</dt><dd>{current?.humidity == null ? '—' : `${current.humidity}%`}</dd></div>
                <div><dt><Wind />Gió</dt><dd>{current?.windSpeed == null ? '—' : `${current.windSpeed.toLocaleString('vi-VN')} km/h`}</dd></div>
                <div><dt><CloudRain />Lượng mưa</dt><dd>{rainLabel(today.rainMm)}</dd></div>
              </dl>
            </div>
            {followingDays.length > 0 && (
              <details className={layout.forecastDetails}>
                <summary>Dự báo các ngày tới</summary>
                <table className={layout.forecastTable}>
                  <thead><tr><th>Ngày</th><th>Thời tiết</th><th>Nhiệt độ</th><th>Mưa</th></tr></thead>
                  <tbody>
                    {followingDays.map(day => (
                      <tr key={day.date}>
                        <td><time dateTime={day.date}>{dayLabel(day.date)}</time></td>
                        <td>{weatherCodeToCondition(day.code)}</td>
                        <td>{Math.round(day.min)}–{Math.round(day.max)}°C</td>
                        <td>{rainLabel(day.rainMm)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>
        )}
      </Panel>
    </div>
  )
}

/** The warning above the figures when rain is likely today or tomorrow. */
export function RainAlert() {
  const [rainy, setRainy] = useState<WeatherDay | null>(null)

  useEffect(() => {
    void load<{ data?: { weather: { daily: WeatherDay[] } }[] }>('/api/weather/live').then((json) =>
      setRainy(json?.data?.[0]?.weather.daily.slice(0, 2).find((d) => d.rainChance >= 70) ?? null)
    )
  }, [])

  if (!rainy) return null
  return (
    <p role="status" style={{ margin: 0, padding: '12px 18px', borderRadius: 'var(--radius-card)', background: 'var(--color-warning-subtle)', color: 'var(--color-warning)', fontSize: 14 }}>
      Dự báo mưa {dayLabel(rainy.date)} (khả năng {rainy.rainChance}%).
    </p>
  )
}

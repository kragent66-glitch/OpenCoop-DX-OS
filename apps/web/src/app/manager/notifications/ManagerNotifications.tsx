// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import { Fragment, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { Bell, CalendarDays, CheckCheck, Eye, FileText, Leaf, Megaphone, Plus, Trash2 } from 'lucide-react'
import type { NotificationDTO } from '@/application/notification/get-notifications-usecase'
import { ListenButton } from '@/components/features/tts/ListenButton'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import layout from '@/components/layout/AppShell/manager-page.module.css'
import styles from './notifications.module.css'

type Inbox = { data: { notifications: NotificationDTO[], unreadCount: number } }
type Dialog = { kind: 'compose' } | { kind: 'view' | 'delete', notice: NotificationDTO }
type InboxAction =
  | { action: 'announce', title: string, body: string }
  | { action: 'delete' | 'mark-read', id: string }
  | { action: 'mark-all-read' }

const day = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' })
const time = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })
const icons = { green: Leaf, blue: Megaphone, amber: Bell, neutral: FileText }
const api = '/api/notifications'

function isWebLink(href: string) {
  try {
    const { protocol } = new URL(href, window.location.href)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

export function ManagerNotifications() {
  const [onlyUnread, setOnlyUnread] = useState(false)
  const [limit, setLimit] = useState(20)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const { mutate } = useSWRConfig()
  const key = api + '?limit=' + (limit + 1)
  const options = { refreshInterval: 30000 }
  const all = useSWR<Inbox>(key, fetchJson, options)
  const allRows = all.data?.data.notifications
  const more = !!allRows && allRows.length > limit
  // The API counts only its returned window. Older unread rows have their own filtered query.
  const unread = useSWR<Inbox>(more ? key + '&filter=unread' : null, fetchJson, options)
  const unreadRows = more ? unread.data?.data.notifications : allRows?.filter(n => !n.read)
  const rows = onlyUnread ? unreadRows : allRows
  const active = onlyUnread && more ? unread : all
  const today = day.format(new Date())
  const yesterday = day.format(Date.now() - 86400000)

  function count(items?: NotificationDTO[]) {
    return items ? ' (' + Math.min(items.length, limit) + (items.length > limit ? '+' : '') + ')' : ''
  }

  function open(next: Dialog) {
    setError('')
    setMessage('')
    setDialog(next)
  }

  async function submit(request: InboxAction) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      let response: Response
      if (request.action === 'delete') {
        response = await fetch(api + '?id=' + encodeURIComponent(request.id), { method: 'DELETE' })
      } else {
        const announcing = request.action === 'announce'
        response = await fetch(announcing ? api + '/announce' : api, {
          method: announcing ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(announcing ? { title: request.title, body: request.body } : request),
        })
      }
      if (!response.ok) throw new Error()
    } catch {
      setError('Không thể thực hiện thao tác. Vui lòng thử lại.')
      setBusy(false)
      return
    }

    setDialog(null)
    if (request.action === 'announce') setMessage('Đã gửi thông báo đến thành viên.')
    try {
      const [updatedAll, updatedUnread] = await Promise.all([
        all.mutate(),
        more ? unread.mutate() : undefined,
        mutate(api + '?limit=5'),
      ])
      const refreshed = [...(updatedAll?.data.notifications ?? []), ...(updatedUnread?.data.notifications ?? [])]
      if (request.action === 'delete' && refreshed.some(n => n.id === request.id)) setError('Anh/chị chỉ xóa được thông báo cá nhân trong hộp thư.')
      if (request.action === 'mark-read' && refreshed.some(n => n.id === request.id && !n.read)) setError('Chỉ có thể đánh dấu thông báo cá nhân là đã đọc.')
      if (request.action === 'mark-all-read' && refreshed.some(n => !n.read)) setMessage('Đã đánh dấu các thông báo cá nhân là đã đọc.')
    } catch {
      setError('Danh sách chưa cập nhật. Vui lòng tải lại trang.')
    } finally {
      setBusy(false)
    }
  }

  const close = () => { if (!busy) { setDialog(null); setError('') } }
  const detail = dialog?.kind === 'view' ? dialog.notice : null

  return (
    <div className={`${layout.page} ${styles.page}`}>
      <header className={`${layout.hero} ${styles.hero}`}>
        <span className={layout.heroIcon}><Bell aria-hidden="true" /></span>
        <div className={layout.heroText}>
          <span className={styles.eyebrow}>Thông báo</span>
          <h1>Tất cả thông báo</h1>
          <p>Quản lý và theo dõi toàn bộ thông báo từ hệ thống.</p>
        </div>
        <div className={layout.heroActions}>
          <Button onClick={() => open({ kind: 'compose' })} disabled={busy}><Plus size={18} />Gửi thông báo đến thành viên</Button>
        </div>
      </header>

      <div className={styles.filters} role="group" aria-label="Lọc thông báo">
        <button aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>Tất cả{count(allRows)}</button>
        <button aria-pressed={onlyUnread} data-unread={!!unreadRows?.length} onClick={() => setOnlyUnread(true)}>Chưa đọc{count(unreadRows)}</button>
        {!!unreadRows?.length && <button className={styles.markAll} disabled={busy} onClick={() => void submit({ action: 'mark-all-read' })}>
          <CheckCheck size={16} />Đánh dấu tất cả đã đọc
        </button>}
      </div>
      {!dialog && error && <p className={styles.error} role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <section className={`${layout.panel} ${styles.list}`} aria-label="Danh sách thông báo">
        {active.error && <p role="alert" className={styles.state}>{LOAD_FAILED_MESSAGE} <button onClick={() => void active.mutate()}>Thử lại</button></p>}
        {!rows && !active.error && <p role="status" className={styles.state}>Đang tải thông báo…</p>}
        {rows?.length === 0 && !active.error && <p role="status" className={styles.state}>{onlyUnread ? 'Không có thông báo chưa đọc' : 'Chưa có thông báo nào'}</p>}
        {rows?.slice(0, limit).map((notice, i) => {
          const at = new Date(notice.created_at)
          const date = day.format(at)
          const current = date === today
          const startGroup = i === 0 || (day.format(new Date(rows[i - 1].created_at)) === today) !== current
          const Icon = icons[notice.tone] ?? Bell
          return <Fragment key={notice.id}>
            {startGroup && <h2 className={styles.group}>{current ? 'Hôm nay' : 'Trước đó'}</h2>}
            <article className={styles.row} data-unread={!notice.read} aria-label={notice.title}>
              <span className={styles.icon}><Icon size={22} aria-hidden="true" /></span>
              <div className={styles.copy}>
                <h3>{notice.title}</h3>
                <p>{notice.detail}</p>
                <div className={styles.meta}>
                  <CalendarDays size={14} aria-hidden="true" />
                  <time dateTime={notice.created_at}>{current ? 'Hôm nay' : date === yesterday ? 'Hôm qua' : date}, {time.format(at)}</time>
                  {!notice.read && <span>Chưa đọc</span>}
                </div>
              </div>
              <div className={styles.actions}>
                <button title="Xem thông báo" aria-label={'Xem ' + notice.title} disabled={busy} onClick={() => open({ kind: 'view', notice })}><Eye size={17} /></button>
                <ListenButton text={notice.title + '. ' + notice.detail} label={'Đọc ' + notice.title} />
                <button title="Xóa khỏi hộp thư" aria-label={'Xóa ' + notice.title} disabled={busy} onClick={() => open({ kind: 'delete', notice })}><Trash2 size={16} /></button>
              </div>
            </article>
          </Fragment>
        })}
        {rows && rows.length > limit && <button className={styles.more} onClick={() => setLimit(limit + 20)}>Tải thêm thông báo</button>}
      </section>

      <Modal isOpen={!!dialog} onClose={close} title={dialog?.kind === 'compose' ? 'Gửi thông báo đến thành viên' : detail?.title ?? 'Xóa thông báo'}>
        {dialog?.kind === 'compose' && <form className={styles.form} onSubmit={event => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const title = String(fields.get('title')).trim()
          const body = String(fields.get('body')).trim()
          if (!title || !body) { setError('Vui lòng nhập tiêu đề và nội dung.'); return }
          void submit({ action: 'announce', title, body })
        }}>
          <label>Tiêu đề<input name="title" required disabled={busy} /></label>
          <label>Nội dung<textarea name="body" rows={5} required disabled={busy} /></label>
          <div className={styles.footer}><Button variant="secondary" onClick={close} disabled={busy}>Hủy</Button><Button type="submit" disabled={busy}>Gửi thông báo</Button></div>
        </form>}
        {detail && <div className={styles.form}>
          <p>{detail.detail}</p>
          <div className={styles.footer}>
            {detail.link_url && isWebLink(detail.link_url) && <a href={detail.link_url}>Mở liên kết</a>}
            {!detail.read && <Button onClick={() => void submit({ id: detail.id, action: 'mark-read' })} disabled={busy}>Đánh dấu đã đọc</Button>}
          </div>
        </div>}
        {dialog?.kind === 'delete' && <div className={styles.form}>
          <p>Xóa “{dialog.notice.title}” khỏi hộp thư của anh/chị?</p>
          <div className={styles.footer}><Button variant="secondary" disabled={busy} onClick={close}>Hủy</Button>
            <Button variant="danger" disabled={busy} onClick={() => void submit({ id: dialog.notice.id, action: 'delete' })}>Xóa khỏi hộp thư</Button></div>
        </div>}
        {error && <p role="alert" className={styles.error}>{error}</p>}
      </Modal>
    </div>
  )
}

// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

"use client"

import React, { useEffect, useRef, useState, useCallback } from 'react'
import Link from 'next/link'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { MapPin, Search, Plus, Trash2, Edit2, List, Loader2, X, ShoppingCart, Store, Warehouse, Users, Phone, Package, EllipsisVertical, LocateFixed } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/Modal/Modal'
import { Button } from '@/components/ui'
import { escapeHtml } from '@/lib/sanitize'
import type { GeocodingResult } from '@/domain/shared/ports/GeocodingPort'
import styles from './partner-map.module.css'
import manager from '@/components/layout/AppShell/manager-page.module.css'
import mapStyles from '@/components/features/map/ZoneMap.module.css'
import { DEFAULT_MAP_VIEW } from '@/lib/map-config'
import { addMapBaseLayers } from '@/components/features/map/map-layers'

type Partner = {
  id: string
  name: string
  partner_type: string
  contact_phone?: string | null
  lat: number
  lng: number
  address?: string | null
  primary_commodities?: string[]
}

const partnerTypes: Record<string, { label: string; icon: typeof Users }> = {
  BUYER: { label: 'Người mua', icon: ShoppingCart },
  MIDDLEMAN: { label: 'Thương lái', icon: Store },
  WAREHOUSE: { label: 'Nhà kho', icon: Warehouse },
}

function hasLocation({ lat, lng }: Pick<Partner, 'lat' | 'lng'>) {
  // Address-only records are stored as (0, 0) when geocoding returns no match.
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)
}

const pin = L.divIcon({
  className: styles.pin,
  iconSize: [44, 44], iconAnchor: [22, 41], popupAnchor: [0, -36],
  html: '<svg aria-hidden="true" width="30" height="38" viewBox="0 0 30 38"><path d="M15 36S2 22 2 15a13 13 0 1 1 26 0c0 7-13 21-13 21Z"/><circle cx="15" cy="15" r="5"/></svg>',
})

export default function PartnerMap() {
  const [partners, setPartners] = useState<Partner[]>([])
  const [isLoadingList, setIsLoadingList] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [category, setCategory] = useState('all')
  const nameInputRef = useRef<HTMLInputElement>(null)
  const visiblePartners = partners.filter(p => category === 'all' || p.partner_type === category)

  useEffect(() => {
    if (isAdding) nameInputRef.current?.focus()
  }, [isAdding])
  const [query, setQuery] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [suggests, setSuggests] = useState<GeocodingResult[]>([])
  const [selected, setSelected] = useState<{ lat: number; lng: number } | null>(null)
  const [flyToLocation, setFlyToLocation] = useState<{ lat: number; lng: number } | null>(null)
  const [form, setForm] = useState<{ name: string; partner_type: string; contact_phone: string; address: string }>({
    name: '',
    partner_type: 'BUYER',
    contact_phone: '',
    address: ''
  })
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Edit State
  const [editingPartner, setEditingPartner] = useState<Partner | null>(null)
  const [editForm, setEditForm] = useState<{ name: string; partner_type: string; contact_phone: string; address: string }>({
    name: '',
    partner_type: 'BUYER',
    contact_phone: '',
    address: ''
  })
  const [isUpdating, setIsUpdating] = useState(false)

  // Delete State
  const [deletingPartner, setDeletingPartner] = useState<Partner | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const dropdownRef = useRef<HTMLDivElement>(null)

  // Load partners from API
  useEffect(() => {
    setIsLoadingList(true)
    fetch('/api/partners')
      .then(r => {
        if (!r.ok) throw new Error('Partner load failed')
        return r.json()
      })
      .then(j => {
        setPartners(Array.isArray(j) ? j : j.data || [])
        setLoadFailed(false)
      })
      .catch(() => {
        setLoadFailed(true)
        toast.error('Không thể tải danh sách đối tác')
      })
      .finally(() => {
        setIsLoadingList(false)
      })
  }, [])

  // Close dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setSuggests([])
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Debounced search with loading indicator
  useEffect(() => {
    if (!query || query.trim().length < 2) {
      setSuggests([])
      setIsSearching(false)
      return
    }

    setIsSearching(true)
    const controller = new AbortController()
    const t = setTimeout(() => {
      fetch(`/api/geocode?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
        .then(r => r.json())
        .then(j => {
          if (!controller.signal.aborted) setSuggests(j.data || j.results || [])
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggests([])
        })
        .finally(() => {
          if (!controller.signal.aborted) setIsSearching(false)
        })
    }, 400)

    return () => { clearTimeout(t); controller.abort() }
  }, [query])

  // Handle map click-to-pick
  const handleMapClick = useCallback((coords: { lat: number; lng: number }) => {
    setSelected(coords)
    setFlyToLocation(coords)
    setIsAdding(true)
    toast.info(`Đã chấm tọa độ: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`)
  }, [])

  // Handle open edit
  const handleOpenEdit = (p: Partner) => {
    setEditingPartner(p)
    setEditForm({
      name: p.name,
      partner_type: p.partner_type,
      contact_phone: p.contact_phone || '',
      address: p.address || ''
    })
  }

  // Handle update partner
  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingPartner) return
    setIsUpdating(true)
    try {
      const res = await fetch(`/api/partners/${editingPartner.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editForm)
      })
      const j = await res.json()
      if (res.ok && j.data) {
        setPartners(prev => prev.map(item => (item.id === editingPartner.id ? j.data : item)))
        toast.success(`Cập nhật thông tin đối tác ${j.data.name} thành công!`)
        setEditingPartner(null)
      } else {
        toast.error(j.error?.message || 'Có lỗi xảy ra khi cập nhật đối tác')
      }
    } catch {
      toast.error('Lỗi kết nối khi cập nhật đối tác')
    } finally {
      setIsUpdating(false)
    }
  }

  // Handle delete partner
  const handleConfirmDelete = async () => {
    if (!deletingPartner) return
    setIsDeleting(true)
    try {
      const res = await fetch(`/api/partners/${deletingPartner.id}`, { method: 'DELETE' })
      if (res.ok) {
        setPartners(prev => prev.filter(p => p.id !== deletingPartner.id))
        toast.success(`Đã xóa đối tác ${deletingPartner.name} thành công!`)
        setDeletingPartner(null)
      } else {
        const j = await res.json().catch(() => ({}))
        toast.error(j.error?.message || 'Không thể xóa đối tác này')
      }
    } catch {
      toast.error('Lỗi kết nối khi xóa đối tác')
    } finally {
      setIsDeleting(false)
    }
  }

  // Handle create partner
  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!form.name.trim()) {
      toast.error('Vui lòng nhập tên đối tác')
      return
    }

    setIsSubmitting(true)
    try {
      const payload: any = {
        name: form.name.trim(),
        partner_type: form.partner_type,
        contact_phone: form.contact_phone.trim() || undefined,
        address: form.address.trim() || undefined
      }

      if (selected) {
        payload.lat = selected.lat
        payload.lng = selected.lng
      }

      const res = await fetch('/api/partners', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const j = await res.json()
      if (res.ok && j.data) {
        setPartners(prev => [j.data, ...prev])
        setForm({ name: '', partner_type: 'BUYER', contact_phone: '', address: '' })
        setSelected(null)
        setIsAdding(false)
        setCategory('all')
        if (hasLocation(j.data)) setFlyToLocation({ lat: j.data.lat, lng: j.data.lng })
        setQuery('')
        toast.success(`Đã thêm đối tác ${j.data.name} thành công!`)
      } else {
        toast.error(j.error?.message || 'Có lỗi xảy ra khi lưu đối tác')
      }
    } catch {
      toast.error('Lỗi kết nối máy chủ khi tạo đối tác')
    } finally {
      setIsSubmitting(false)
    }
  }

  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markersLayerRef = useRef<L.LayerGroup | null>(null)

  // Initialize pure Leaflet map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return

    const map = L.map(mapContainerRef.current, {
      ...DEFAULT_MAP_VIEW,
      minZoom: 4,
      zoomSnap: 0.25,
      maxBounds: [
        [8.0, 102.0],
        [23.5, 109.5]
      ],
      maxBoundsViscosity: 1.0,
    })

    addMapBaseLayers(map)

    const markersLayer = L.layerGroup().addTo(map)
    markersLayerRef.current = markersLayer

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (e && e.latlng) {
        handleMapClick({ lat: e.latlng.lat, lng: e.latlng.lng })
      }
    })

    mapRef.current = map
    const resizeTimer = setTimeout(() => {
      map.invalidateSize()
    }, 250)

    const handleWindowResize = () => {
      map.invalidateSize()
    }
    window.addEventListener('resize', handleWindowResize)

    return () => {
      clearTimeout(resizeTimer)
      window.removeEventListener('resize', handleWindowResize)
      map.remove()
      mapRef.current = null
      markersLayerRef.current = null
    }
  }, [handleMapClick])

  // Sync partners markers
  useEffect(() => {
    if (!mapRef.current || !markersLayerRef.current) return
    markersLayerRef.current.clearLayers()

    partners.filter(p => (category === 'all' || p.partner_type === category) && hasLocation(p)).forEach(p => {
      const marker = L.marker([p.lat, p.lng], { icon: pin, title: p.name })
      
      const safeName = escapeHtml(p.name)
      const safeType = escapeHtml(partnerTypes[p.partner_type]?.label || p.partner_type)
      const safePhone = escapeHtml(p.contact_phone)
      const safeAddress = escapeHtml(p.address)

      const popupDiv = document.createElement('div')
      popupDiv.className = styles.popupContent
      popupDiv.innerHTML = `
        <div class="${styles.popupTitle}">${safeName}</div>
        <span class="${styles.popupBadge}">${safeType}</span>
        ${safePhone ? `<div class="${styles.popupInfo}">SĐT: <strong>${safePhone}</strong></div>` : ''}
        ${safeAddress ? `<div class="${styles.popupInfo}">Đ/c: ${safeAddress}</div>` : ''}
        <div class="${styles.popupActions}">
          <button type="button" class="${styles.popupBtnEdit}" data-action="edit" title="Chỉnh sửa thông tin">
            Sửa
          </button>
          <button type="button" class="${styles.popupBtnDelete}" data-action="delete" title="Xóa đối tác">
            Xóa
          </button>
        </div>
      `

      popupDiv.querySelector('[data-action="edit"]')?.addEventListener('click', (ev) => {
        ev.stopPropagation()
        handleOpenEdit(p)
      })

      popupDiv.querySelector('[data-action="delete"]')?.addEventListener('click', (ev) => {
        ev.stopPropagation()
        setDeletingPartner(p)
      })

      marker.bindPopup(popupDiv, { maxWidth: 260, maxHeight: 190, autoPanPadding: [12, 12] })
      markersLayerRef.current?.addLayer(marker)
    })
  }, [partners, category])

  // Fit real locations when the loaded list changes, not while selecting a pin.
  useEffect(() => {
    const points = partners.filter(hasLocation).map(p => [p.lat, p.lng] as [number, number])
    if (points.length && mapRef.current) {
      const narrow = (mapContainerRef.current?.clientWidth ?? 0) <= 500
      mapRef.current.fitBounds(L.latLngBounds(points), {
        paddingTopLeft: [40, narrow ? 112 : 40], paddingBottomRight: [40, narrow ? 66 : 40], maxZoom: DEFAULT_MAP_VIEW.zoom,
      })
    }
  }, [partners])

  // Sync selected coordinate marker
  useEffect(() => {
    if (!mapRef.current) return
    if (!selected) return
    const marker = L.marker([selected.lat, selected.lng], { icon: pin, opacity: 0.8, title: 'Vị trí đang chấm ghim' })
    marker.bindPopup(`<strong>Vị trí đang chấm ghim</strong><div>Tọa độ: ${selected.lat.toFixed(4)}, ${selected.lng.toFixed(4)}</div>`)
    marker.addTo(mapRef.current)
    return () => { marker.remove() }
  }, [selected])

  // Finish positioning before a keyboard user opens the marker popup.
  useEffect(() => {
    if (flyToLocation && mapRef.current) {
      mapRef.current.setView([flyToLocation.lat, flyToLocation.lng], 15, { animate: false })
    }
  }, [flyToLocation])

  // Can submit if name is present AND (coordinates are selected OR address text is provided)
  const canSubmit = form.name.trim().length > 0 && (selected !== null || form.address.trim().length > 0)

  return (
    <section className={`${manager.panel} ${styles.board}`} aria-label="Quản lý đối tác">
      <div className={styles.toolbar}>
        <div className={styles.chips} role="group" aria-label="Loại đối tác">
          <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>
            Tất cả{!isLoadingList && !loadFailed && ` · ${partners.length}`}
          </button>
          {Object.entries(partnerTypes).map(([type, { icon: Icon, label }]) => (
            <button key={type} type="button" aria-pressed={category === type} onClick={() => setCategory(type)}>
              <Icon size={17} aria-hidden="true" />{label}{!isLoadingList && !loadFailed && ` · ${partners.filter(p => p.partner_type === type).length}`}
            </button>
          ))}
        </div>
        <div className={styles.actions}>
          <Link href="/manager/partners"><List size={17} aria-hidden="true" />Danh bạ đối tác</Link>
          <button type="button" className={styles.add} onClick={() => setIsAdding(value => !value)} aria-expanded={isAdding} aria-controls="add-partner-form">
            {isAdding ? <X size={17} aria-hidden="true" /> : <Plus size={17} aria-hidden="true" />}
            {isAdding ? 'Đóng biểu mẫu' : 'Thêm đối tác'}
          </button>
        </div>
      </div>
      <div className={styles.workspace}>
        <section className={`${mapStyles.mapFrame} ${styles.mapFrame}`} aria-label="Bản đồ đối tác">
          <div ref={mapContainerRef} className={mapStyles.mapCanvas} />
          <div className={styles.hint}><LocateFixed size={16} aria-hidden="true" />Kéo để xem bản đồ, nhấn để chấm ghim mới</div>
        </section>
        <div className={styles.sidebar}>
        {/* Keep the map interactive while the form is open. */}
        {isAdding && <div id="add-partner-form" className={styles.panel}>
          <div className="px-5 py-4 border-b border-[var(--color-border-default)] bg-[var(--color-surface-card)]">
            <h2 className="font-semibold text-[var(--color-ink-primary)]">Thêm Đối Tác Mới</h2>
            <p className="text-xs text-[var(--color-ink-secondary)] mt-0.5">Tìm kiếm địa điểm hoặc nhấp trực tiếp lên bản đồ</p>
          </div>
          <div className="p-5">
            <form onSubmit={handleCreate} className="flex flex-col gap-4">
              
              {/* Location Search Field */}
              <div className="relative" ref={dropdownRef}>
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-[var(--color-ink-tertiary)]" aria-hidden="true" />
                <input 
                  type="text"
                  aria-label="Tìm kiếm vị trí"
                  placeholder="Tìm kiếm vị trí trên bản đồ..." 
                  value={query} 
                  onChange={e => setQuery(e.target.value)} 
                  className="w-full pl-9 pr-9 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] placeholder-[var(--color-ink-tertiary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
                />
                {isSearching && (
                  <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-[var(--color-primary)]" aria-hidden="true" />
                )}
                {!isSearching && query && (
                  <button
                    type="button"
                    onClick={() => { setQuery(''); setSuggests([]); }}
                    className="absolute right-3 top-2.5 text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-primary)]"
                    aria-label="Xóa từ khóa tìm kiếm"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
                
                {/* Search Suggestion Dropdown with Opaque CSS */}
                {suggests.length > 0 && (
                  <div className={styles.suggestDropdown}>
                    {suggests.map((s, i) => (
                      <button 
                        type="button"
                        key={i} 
                        className={styles.suggestItem}
                        onClick={() => {
                          const lat = parseFloat(s.lat)
                          const lng = parseFloat(s.lon)
                          if (!hasLocation({ lat, lng })) return
                          setSelected({ lat, lng })
                          setFlyToLocation({ lat, lng })
                          setForm({ ...form, address: s.display_name })
                          setSuggests([])
                          setQuery('')
                          toast.success('Đã chọn vị trí từ gợi ý!')
                        }}
                      >
                        <div className={styles.suggestContent}>
                          <MapPin className={styles.suggestIcon} aria-hidden="true" />
                          <span className={styles.suggestText}>{s.display_name}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Selected Coordinates Badge */}
              {selected ? (
                <div className="text-xs text-[var(--color-primary)] bg-[var(--color-primary)]/10 px-3 py-2 rounded-lg flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Tọa độ: {selected.lat.toFixed(4)}, {selected.lng.toFixed(4)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    className="text-[var(--color-ink-tertiary)] hover:text-danger ml-2"
                    title="Hủy chọn tọa độ"
                    aria-label="Hủy chọn tọa độ"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="text-xs text-[var(--color-ink-tertiary)] bg-[var(--color-surface-card)] px-3 py-2 rounded-lg border border-dashed border-[var(--color-border-default)] flex items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Mẹo: Nhấp chuột vào điểm bất kỳ trên bản đồ để ghim</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5 col-span-2">
                  <label className="text-xs font-medium text-[var(--color-ink-secondary)]">
                    Tên đối tác <span className="text-danger">*</span>
                  </label>
                  <input
                    ref={nameInputRef}
                    aria-label="Tên đối tác"
                    required
                    placeholder="Nhập tên đối tác" 
                    value={form.name} 
                    onChange={e => setForm({ ...form, name: e.target.value })} 
                    className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors" 
                  />
                </div>
                
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Loại đối tác</label>
                  <select 
                    aria-label="Loại đối tác"
                    value={form.partner_type} 
                    onChange={e => setForm({ ...form, partner_type: e.target.value })} 
                    className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
                  >
                    {Object.entries(partnerTypes).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Số điện thoại</label>
                  <input 
                    aria-label="Số điện thoại"
                    placeholder="VD: 0987654321" 
                    value={form.contact_phone} 
                    onChange={e => setForm({ ...form, contact_phone: e.target.value })} 
                    className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors" 
                  />
                </div>

                <div className="space-y-1.5 col-span-2">
                  <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Địa chỉ chi tiết</label>
                  <input 
                    aria-label="Địa chỉ chi tiết"
                    placeholder="Nhập địa chỉ hoặc chọn từ gợi ý..." 
                    value={form.address} 
                    onChange={e => setForm({ ...form, address: e.target.value })} 
                    className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors" 
                  />
                </div>
              </div>

              <button 
                type="submit" 
                disabled={!canSubmit || isSubmitting} 
                className="mt-2 w-full flex items-center justify-center gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-primary-foreground px-4 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Đang lưu đối tác...
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Thêm Đối Tác
                  </>
                )}
              </button>
            </form>
          </div>
        </div>}

        {/* Partners List */}
        {!isAdding && <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <Users size={22} aria-hidden="true" />
            <div><h2>Danh sách đối tác</h2>
              {!isLoadingList && !loadFailed && <div className={styles.listMeta}>
                <span>{visiblePartners.length} đối tác</span>
                {category !== 'all' && <span className={styles.badge}>{partnerTypes[category].label}</span>}
              </div>}
            </div>
          </div>
          <div className={styles.cards}>
            {isLoadingList ? (
              <div className="text-center py-12 text-[var(--color-ink-tertiary)] flex flex-col items-center gap-2">
                <Loader2 className="h-6 w-6 animate-spin text-[var(--color-primary)]" aria-hidden="true" />
                <p className="text-xs">Đang tải danh sách đối tác...</p>
              </div>
            ) : loadFailed ? (
              <p role="alert" className="p-4 text-sm text-ink-secondary">Không thể tải danh sách đối tác</p>
            ) : partners.length === 0 ? (
              <p className="p-4 text-sm text-ink-secondary">Chưa có đối tác nào. Bấm Thêm đối tác để bắt đầu.</p>
            ) : visiblePartners.length === 0 ? (
              <p className="p-4 text-sm text-ink-secondary">Không có đối tác thuộc loại này</p>
            ) : (
              visiblePartners.map(p => {
                const Icon = partnerTypes[p.partner_type]?.icon ?? Users
                return (
                  <article key={p.id} className={styles.partnerItem} aria-label={p.name}>
                    <div className={styles.cardHead}>
                      <span className={styles.cardIcon}><Icon size={17} aria-hidden="true" /></span>
                      <div><h3>{p.name}</h3><span className={styles.badge}>{partnerTypes[p.partner_type]?.label ?? p.partner_type}</span></div>
                      <div className={styles.cardActions}>
                        <button type="button" onClick={() => handleOpenEdit(p)} aria-label="Chỉnh sửa đối tác" title="Chỉnh sửa đối tác"><Edit2 size={16} /></button>
                        <details>
                          <summary aria-label={`Thao tác khác cho ${p.name}`} title="Thao tác khác"><EllipsisVertical size={17} /></summary>
                          <button type="button" className={styles.remove} onClick={() => setDeletingPartner(p)}><Trash2 size={15} />Xóa đối tác</button>
                        </details>
                      </div>
                    </div>
                    <div className={styles.facts}>
                      <button type="button" disabled={!hasLocation(p)} aria-label={`Định vị ${p.name} trên bản đồ`}
                        title={hasLocation(p) ? 'Định vị trên bản đồ' : 'Chưa có tọa độ'} onClick={() => {
                          mapContainerRef.current?.scrollIntoView({ block: 'center' })
                          setFlyToLocation({ lat: p.lat, lng: p.lng })
                        }}>
                        <MapPin size={14} aria-hidden="true" />{p.address || (hasLocation(p) ? 'Định vị trên bản đồ' : 'Chưa có vị trí')}
                      </button>
                      {p.contact_phone && <span><Phone size={14} aria-hidden="true" />{p.contact_phone}</span>}
                      {!!p.primary_commodities?.length && <span><Package size={14} aria-hidden="true" />{p.primary_commodities.join(', ')}</span>}
                    </div>
                  </article>
                )
              })
            )}
          </div>
        </div>}
        </div>
      </div>

      {/* Edit Partner Modal */}
      <Modal
        isOpen={!!editingPartner}
        onClose={() => setEditingPartner(null)}
        title="Chỉnh sửa thông tin đối tác"
      >
        <form onSubmit={handleUpdate} className="p-4 space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Tên đối tác</label>
            <input
              required
              aria-label="Tên đối tác"
              value={editForm.name}
              onChange={e => setEditForm({ ...editForm, name: e.target.value })}
              className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Loại đối tác</label>
              <select
                aria-label="Loại đối tác"
                value={editForm.partner_type}
                onChange={e => setEditForm({ ...editForm, partner_type: e.target.value })}
                className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
              >
                {Object.entries(partnerTypes).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Số điện thoại</label>
              <input
                aria-label="Số điện thoại"
                value={editForm.contact_phone}
                onChange={e => setEditForm({ ...editForm, contact_phone: e.target.value })}
                className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--color-ink-secondary)]">Địa chỉ</label>
            <input
              aria-label="Địa chỉ"
              value={editForm.address}
              onChange={e => setEditForm({ ...editForm, address: e.target.value })}
              className="w-full px-3 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-default)] rounded-lg text-sm text-[var(--color-ink-primary)] focus:outline-none focus:border-[var(--color-primary)] focus:ring-1 focus:ring-[var(--color-primary)] transition-colors"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditingPartner(null)} disabled={isUpdating}>
              Hủy
            </Button>
            <Button type="submit" variant="primary" disabled={isUpdating}>
              {isUpdating ? 'Đang lưu...' : 'Lưu thay đổi'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!deletingPartner}
        onClose={() => setDeletingPartner(null)}
        title="Xác nhận xóa đối tác"
      >
        <div className="p-4 space-y-4">
          <p className="text-sm text-[var(--color-ink-secondary)]">
            Bạn có chắc chắn muốn xóa đối tác <strong>{deletingPartner?.name}</strong> khỏi hệ thống? Thao tác này không thể hoàn tác.
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" onClick={() => setDeletingPartner(null)} disabled={isDeleting}>
              Hủy
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmDelete}
              disabled={isDeleting}
              className="bg-danger hover:bg-[var(--color-danger-hover)] text-ink-inverse"
            >
              {isDeleting ? 'Đang xóa...' : 'Xác nhận xóa'}
            </Button>
          </div>
        </div>
      </Modal>

    </section>
  )
}

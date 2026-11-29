// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { BarChart3, ShoppingBasket, Download, Layers, Leaf, MapPin, Scan, Sprout, Target, Wheat } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Pill } from '@/components/ui/Pill'
import diagram from '@/components/features/map/ZoneMap.module.css'
import { toCsv } from '@/infrastructure/db/weighing/csv'
import { fetchJson, LOAD_FAILED_MESSAGE } from '@/lib/api/fetch-json'
import { isCultivating, parcelStatusLabel, PARCEL_STATUS_CONFIG } from '@/lib/map-config'
import FarmZoneMap, { hasValidGeometry, toGeoJSONFeature, type ZoneParcel } from './FarmZoneMap'
import styles from '../FarmZoneReadOnly.module.css'

const hectares = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const timestamp = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' })
const columns = ['Mã vùng', 'Tên vùng', 'Nông hộ', 'Cây trồng', 'Diện tích (ha)', 'Trạng thái']

function areaTotal(rows: ZoneParcel[]) {
  if (rows.some(p => p.area_ha == null)) return '—'
  return hectares.format(rows.reduce((sum, p) => sum + Number(p.area_ha), 0)) + ' ha'
}

function download(contents: string, mime: string, filename: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export default function FarmZoneWorkspace() {
  const householdId = useSearchParams().get('householdId')
  return <ZoneWorkspace key={householdId} householdId={householdId} />
}

function ZoneWorkspace({ householdId }: { householdId: string | null }) {
  const [parcels, setParcels] = useState<ZoneParcel[]>([])
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [excluded, setExcluded] = useState<string[]>([])
  const [crop, setCrop] = useState('')
  const [minimum, setMinimum] = useState('')
  const [maximum, setMaximum] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [focused, setFocused] = useState<ZoneParcel | null>(null)
  const mapArea = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    const query = householdId ? '?' + new URLSearchParams({ household_id: householdId }) : ''
    fetchJson<{ data: ZoneParcel[] }>('/api/farm/parcels' + query)
      .then(result => {
        if (!active) return
        if (!Array.isArray(result.data)) throw new Error(LOAD_FAILED_MESSAGE)
        setParcels(result.data)
        setLoadedAt(new Date())
      })
      .catch(() => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [householdId])

  const statuses = Array.from(new Set([...Object.keys(PARCEL_STATUS_CONFIG), ...parcels.map(p => p.status)]))
  const crops = Array.from(new Set(parcels.map(p => p.crop_type).filter((value): value is string => !!value)))
  const invalidArea = minimum !== '' && maximum !== '' && Number(minimum) > Number(maximum)
  const visible = useMemo(() => parcels.filter(p =>
    !excluded.includes(p.status) && (!crop || crop === p.crop_type) &&
    (!minimum || (p.area_ha != null && p.area_ha >= Number(minimum))) &&
    (!maximum || (p.area_ha != null && p.area_ha <= Number(maximum)))
  ), [parcels, excluded, crop, minimum, maximum])
  const drawn = visible.filter(p => hasValidGeometry(p.polygon_geojson))
  const hasBoundaries = parcels.some(p => hasValidGeometry(p.polygon_geojson))
  const selected = visible.filter(p => checked.includes(p.id))
  const activeStatuses = statuses.filter(s => !excluded.includes(s))
  const statusChoice = excluded.length === 0 ? 'all' : activeStatuses.length === 1 ? activeStatuses[0] : 'custom'
  const summary = [
    { label: 'Tổng số', value: visible.length, icon: Sprout },
    { label: 'Tổng diện tích', value: areaTotal(visible), icon: Layers },
    { label: 'Đang canh tác', value: areaTotal(visible.filter(p => isCultivating(p.status))), icon: Leaf },
    { label: 'Đã duyệt thu hoạch', value: areaTotal(visible.filter(p => p.status === 'HARVEST_APPROVED')), icon: ShoppingBasket },
    { label: 'Đã thu hoạch', value: areaTotal(visible.filter(p => p.status === 'HARVESTED')), icon: Wheat },
    { label: 'Khởi tạo', value: areaTotal(visible.filter(p => p.status === 'DRAFT')), icon: Sprout },
    { label: 'Đã vẽ ranh giới', value: drawn.length, icon: Scan },
  ]

  function focusParcel(parcel: ZoneParcel) {
    setFocused({ ...parcel })
    mapArea.current?.scrollIntoView({ block: 'nearest' })
  }

  function exportList() {
    const rows = selected.length ? selected : visible
    const csv = toCsv(columns, rows.map(p => [
      p.parcel_code ?? '', p.name ?? '', p.household?.name ?? '', p.crop_type ?? '',
      p.area_ha == null ? '' : hectares.format(p.area_ha), parcelStatusLabel(p.status),
    ]))
    download('\uFEFF' + csv, 'text/csv;charset=utf-8', 'vung-trong.csv')
  }

  return (
    <div className={styles.root}>
      <div className={styles.hero}>
        <PageHeader icon={<Sprout />} title="Vùng trồng" description="Theo dõi thông tin, diện tích và hiện trạng các vùng trồng của HTX." />
        <div className={styles.facts}>
          <span>Tổng số <b>{loadedAt ? parcels.length : '—'}</b></span>
          <span>Tổng diện tích <b>{loadedAt ? areaTotal(parcels) : '—'}</b></span>
          <span>Đang canh tác <b>{loadedAt ? areaTotal(parcels.filter(p => isCultivating(p.status))) : '—'}</b></span>
          {loadedAt && <small>Dữ liệu tải lúc <time dateTime={loadedAt.toISOString()}>{timestamp.format(loadedAt)}</time></small>}
        </div>
      </div>

      <div className={styles.workspace}>
        <div ref={mapArea} className={styles.mapArea}>
          <FarmZoneMap parcels={visible} householdId={householdId} selectedParcel={focused} showSetup={!!loadedAt && !hasBoundaries} />
        </div>
        <aside className={styles.filters} aria-label="Bộ lọc hiển thị" onChange={() => { setChecked([]); setFocused(null) }}>
          <h2>Bộ lọc hiển thị</h2>
          <div className={styles.statusList}>
            {statuses.map(s => <label key={s}><input type="checkbox" checked={!excluded.includes(s)} onChange={e =>
              setExcluded(prev => e.target.checked ? prev.filter(value => value !== s) : [...prev, s])} />{parcelStatusLabel(s)}</label>)}
          </div>
          <label>Trạng thái canh tác
            <select value={statusChoice} onChange={e => setExcluded(e.target.value === 'all' ? [] : statuses.filter(s => s !== e.target.value))}>
              <option value="all">Tất cả trạng thái</option>
              {statusChoice === 'custom' && <option value="custom">Theo lựa chọn</option>}
              {statuses.map(s => <option key={s} value={s}>{parcelStatusLabel(s)}</option>)}
            </select>
          </label>
          <fieldset><legend>Diện tích (ha)</legend><div className={styles.range}>
            <input type="number" aria-label="Từ (ha)" min="0" step="any" placeholder="Từ (ha)" value={minimum} onChange={e => setMinimum(e.target.value)} />
            <span aria-hidden="true">→</span>
            <input type="number" aria-label="Đến (ha)" min="0" step="any" placeholder="Đến (ha)" value={maximum} onChange={e => setMaximum(e.target.value)} />
          </div>{invalidArea && <small role="status">Diện tích tối đa phải lớn hơn hoặc bằng tối thiểu.</small>}</fieldset>
          <label>Loại cây trồng<select value={crop} onChange={e => setCrop(e.target.value)}>
            <option value="">Tất cả</option>{crops.map(c => <option key={c}>{c}</option>)}
          </select></label>
        </aside>
      </div>

      <section className={styles.panel} aria-label="Dữ liệu tổng hợp">
        <header><h2><BarChart3 /> Dữ liệu tổng hợp</h2><small>Theo bộ lọc đang chọn</small></header>
        <dl className={styles.metrics}>{summary.map(({ label, value, icon: Icon }) => <div key={label}>
          <Icon aria-hidden="true" /><dt>{label}</dt><dd>{loadedAt ? value : '—'}</dd>
        </div>)}</dl>
      </section>

      <section className={styles.panel} aria-label="Danh sách thửa">
        <header><h2><Sprout /> Danh sách vùng trồng{loadedAt && ' (' + visible.length + ')'}</h2>
          <div className={styles.actions}>
            <button disabled={!drawn.length} onClick={() => download(JSON.stringify({ type: 'FeatureCollection', features: drawn.map(toGeoJSONFeature) }), 'application/geo+json', 'vung-trong.geojson')}>Xuất GeoJSON</button>
            <button disabled={!visible.length} onClick={exportList}><Download size={15} />{selected.length ? 'Xuất đã chọn (' + selected.length + ')' : 'Xuất danh sách'}</button>
          </div>
        </header>
        {visible.length ? <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Bảng vùng trồng">
          <table><thead><tr>
            <th><label><input type="checkbox" aria-label="Chọn tất cả vùng đang hiển thị" checked={selected.length === visible.length}
              ref={node => { if (node) node.indeterminate = selected.length > 0 && selected.length < visible.length }}
              onChange={e => setChecked(e.target.checked ? visible.map(p => p.id) : [])} /></label></th>
            {columns.map(col => <th key={col} scope="col">{col}</th>)}<th scope="col"><MapPin size={15} aria-label="Vị trí" /></th>
          </tr></thead><tbody>{visible.map(p => {
            const name = p.parcel_code || p.name || 'Thửa đất'
            const located = hasValidGeometry(p.polygon_geojson) || (Number.isFinite(p.centroid_lat) && Number.isFinite(p.centroid_lng))
            return <tr key={p.id} data-focused={focused?.id === p.id || undefined} onClick={() => { if (located) focusParcel(p) }}>
              <td onClick={e => e.stopPropagation()}><label><input type="checkbox" aria-label={'Chọn ' + name} checked={checked.includes(p.id)}
                onChange={e => setChecked(prev => e.target.checked ? [...prev, p.id] : prev.filter(id => id !== p.id))} /></label></td>
              <td>{p.parcel_code || '—'}</td><td>{p.name || '—'}</td><td>{p.household?.name || '—'}</td><td>{p.crop_type || '—'}</td>
              <td>{p.area_ha == null ? '—' : hectares.format(p.area_ha)}</td>
              <td><Pill tone={p.status === 'HARVESTED' ? 'blue' : p.status === 'DRAFT' ? 'amber' : isCultivating(p.status) ? 'green' : 'neutral'}>{parcelStatusLabel(p.status)}</Pill></td>
              <td><button disabled={!located} aria-label={'Định vị ' + name + ' trên bản đồ'} title={located ? 'Định vị trên bản đồ' : 'Chưa có tọa độ'} onClick={e => { e.stopPropagation(); focusParcel(p) }}><Target size={15} /></button></td>
            </tr>
          })}</tbody></table>
        </div> : <p className={styles.message} role={loadFailed ? 'alert' : 'status'}>{loadFailed ? LOAD_FAILED_MESSAGE : loadedAt ? 'Không tìm thấy thửa đất nào' : 'Đang tải vùng trồng…'}</p>}
      </section>
      {loadedAt && !hasBoundaries && visible.length > 0 && <section className={diagram.zoneDiagram} aria-label="Sơ đồ thửa">
        <div className={diagram.zoneDiagramHead}><h2>Sơ đồ thửa</h2><span>Chưa có ranh giới: vị trí các ô không đúng thực tế</span></div>
        <div className={diagram.schematic}>{visible.map(p => <div key={p.id} className={diagram.zoneBlock} data-status={p.status} data-size={(p.area_ha ?? 0.5) < 0.5 ? 's' : (p.area_ha ?? 0.5) < 1.5 ? 'm' : 'l'}>
          <strong>{p.parcel_code || p.name}</strong><span>{parcelStatusLabel(p.status)}</span>
        </div>)}</div>
      </section>}
    </div>
  )
}

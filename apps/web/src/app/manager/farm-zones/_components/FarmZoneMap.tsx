// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { MultiPolygon, Polygon } from 'geojson'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Maximize, Minimize } from 'lucide-react'
import { addMapBaseLayers } from '@/components/features/map/map-layers'
import shared from '@/components/features/map/ZoneMap.module.css'
import { DEFAULT_MAP_VIEW, PARCEL_STATUS_CONFIG, parcelStatusLabel } from '@/lib/map-config'
import { escapeHtml } from '@/lib/sanitize'
import styles from './FarmZoneMap.module.css'

export type ZoneParcel = {
  id: string
  parcel_code?: string
  name?: string
  status: string
  crop_type?: string
  polygon_geojson?: { type: string; coordinates: unknown[] } | null
  centroid_lat?: number | null
  centroid_lng?: number | null
  household?: { name?: string } | null
  area_ha?: number | null
  crop_cycles?: { crop_name?: string }[]
}

function validCoordinate(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
}

function validPolygon(rings: unknown) {
  return Array.isArray(rings) && rings.length > 0 && rings.every(ring =>
    Array.isArray(ring) && ring.length >= 4 &&
    ring.every(point => Array.isArray(point) && validCoordinate(point[0], 180) && validCoordinate(point[1], 90)) &&
    ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1])
}

export function hasValidGeometry(geometry?: ZoneParcel['polygon_geojson']): geometry is Polygon | MultiPolygon {
  if (geometry?.type === 'Polygon') return validPolygon(geometry.coordinates)
  return geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) &&
    geometry.coordinates.length > 0 && geometry.coordinates.every(validPolygon)
}

export function toGeoJSONFeature(parcel: ZoneParcel) {
  const { parcel_code, status, crop_type, household, area_ha } = parcel
  return { type: 'Feature' as const, properties: { parcel_code, status, crop_type, household, area_ha }, geometry: parcel.polygon_geojson }
}

const leafPin = L.divIcon({
  className: styles.pin, iconSize: [44, 44], iconAnchor: [22, 40], popupAnchor: [0, -35],
  html: '<svg aria-hidden="true" width="30" height="38" viewBox="0 0 30 38"><path d="M15 36C13 33 2 22 2 15a13 13 0 0 1 26 0c0 7-11 18-13 21Z"/><path d="M9 20c-1-7 4-11 13-11-1 9-4 13-11 12m-3 3 10-11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
})

const popupOptions: L.PopupOptions = {
  autoPanPaddingTopLeft: [10, 98], autoPanPaddingBottomRight: [10, 36], maxHeight: 130,
}

function parcelLayers(parcel: ZoneParcel) {
  const name = parcel.parcel_code || parcel.name || 'Thửa đất'
  const popup = `<strong>${escapeHtml(name)}</strong>
    <div>Trạng thái: ${escapeHtml(parcelStatusLabel(parcel.status) || '—')}</div>
    <div>Cây trồng: ${escapeHtml(parcel.crop_type || '—')}</div>
    <div>Nông hộ: ${escapeHtml(parcel.household?.name || '—')}</div>
    <div>Diện tích: ${escapeHtml(parcel.area_ha == null ? '—' : parcel.area_ha + ' ha')}</div>`
  const config = PARCEL_STATUS_CONFIG[parcel.status] ?? PARCEL_STATUS_CONFIG.DRAFT
  const boundary = hasValidGeometry(parcel.polygon_geojson)
    ? L.geoJSON(parcel.polygon_geojson, { style: { color: config.color, fillColor: config.fillColor, weight: 2, fillOpacity: 0.4 } }).bindPopup(popup, popupOptions)
    : null
  const bounds = boundary?.getBounds()
  const point = validCoordinate(parcel.centroid_lat, 90) && validCoordinate(parcel.centroid_lng, 180)
    ? [parcel.centroid_lat, parcel.centroid_lng] as L.LatLngTuple
    : bounds?.getCenter()
  const marker = point ? L.marker(point, { icon: leafPin, title: name, alt: name }).bindPopup(popup, popupOptions) : null
  return { id: parcel.id, boundary, bounds, marker, point, popup }
}

interface Props {
  parcels: ZoneParcel[]
  selectedParcel: ZoneParcel | null
  householdId: string | null
  showSetup: boolean
}

export default function FarmZoneMap({ parcels, selectedParcel, householdId, showSetup }: Props) {
  const frame = useRef<HTMLElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const [boundaries, setBoundaries] = useState(true)
  const [markers, setMarkers] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)
  const layers = useMemo(() => parcels.map(parcelLayers), [parcels])

  useEffect(() => {
    if (!canvas.current) return
    const map = L.map(canvas.current, {
      ...DEFAULT_MAP_VIEW, minZoom: 6, maxZoom: 24, fadeAnimation: false,
      maxBounds: [[8, 102], [23.5, 109.5]], maxBoundsViscosity: 1,
    })
    addMapBaseLayers(map)
    mapRef.current = map
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => map.invalidateSize())
    resize?.observe(canvas.current)
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === frame.current)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      resize?.disconnect()
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const points: L.LatLngExpression[] = []
    let drawn = false
    for (const { bounds, point } of layers) {
      if (bounds) {
        points.push(bounds.getSouthWest(), bounds.getNorthEast())
        drawn = true
      }
      if (point) points.push(point)
    }
    if (points.length) map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: drawn ? 19 : DEFAULT_MAP_VIEW.zoom })
  }, [layers])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const visible = L.layerGroup()
    for (const { boundary, marker } of layers) {
      if (boundary && boundaries) visible.addLayer(boundary)
      if (marker && markers) visible.addLayer(marker)
    }
    visible.addTo(map)
    return () => { visible.remove() }
  }, [layers, boundaries, markers])

  useEffect(() => {
    const map = mapRef.current
    const selected = layers.find(layer => layer.id === selectedParcel?.id)
    if (!map || !selected?.point) return
    if (selected.bounds) map.fitBounds(selected.bounds, { padding: [40, 40], animate: false, maxZoom: 18 })
    else map.setView(selected.point, 16, { animate: false })
    map.openPopup(selected.popup, selected.point, popupOptions)
    return () => { map.closePopup() }
  }, [selectedParcel, layers])

  async function toggleFullscreen() {
    if (document.fullscreenElement === frame.current) await document.exitFullscreen()
    else if (!fullscreen && frame.current?.requestFullscreen) {
      try {
        await frame.current.requestFullscreen()
      } catch {
        setFullscreen(true)
      }
    } else setFullscreen(!fullscreen)
  }

  return (
    <section ref={frame} className={`${shared.mapFrame} ${styles.frame}`} data-expanded={fullscreen}
      aria-label="Bản đồ thửa đất" onKeyDown={event => {
        if (event.key === 'Escape' && !document.fullscreenElement) setFullscreen(false)
      }}>
      <div ref={canvas} className={`${shared.mapCanvas} ${styles.canvas}`} />
      <div className={styles.toolbar}>
        <label><input type="checkbox" checked={boundaries} onChange={event => setBoundaries(event.target.checked)} />Ranh giới</label>
        <label><input type="checkbox" checked={markers} onChange={event => setMarkers(event.target.checked)} />Điểm đánh dấu</label>
      </div>
      <button className={styles.fullscreen} type="button" onClick={toggleFullscreen} aria-pressed={fullscreen}
        aria-label={fullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'} title={fullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}>
        {fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
      </button>
      <div className={styles.details}>
        {showSetup && <div className={styles.setup}>
          <strong>Chưa có ranh giới thửa đất nào</strong>
          <a href={householdId ? `/officer/farm-zones/setup?householdId=${encodeURIComponent(householdId)}` : '/officer/farm-zones/setup'}>Vẽ ranh giới ngay</a>
        </div>}
        <div className={styles.legend} aria-label="Chú giải trạng thái thửa">
          {Object.entries(PARCEL_STATUS_CONFIG).map(([status, config]) => (
            <span key={status}><i className={shared.swatch} style={{ background: config.color }} aria-hidden="true" />{config.label}</span>
          ))}
        </div>
      </div>
    </section>
  )
}

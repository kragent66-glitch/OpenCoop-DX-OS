// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client'

import React, { useState } from 'react'
import { CalendarDays, FileText, Mail, Pencil, Phone, Sprout } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { Card, Button } from '@/components/ui'
import { Panel } from '@/components/ui/Panel'
import { htxProfileUpdateSchema, type HtxProfileUpdateInput } from '@/lib/validations/htx-profile.schema'
import type { HtxProfile } from '@/domain/profile/entities/HtxProfile'
import { hasPack } from '@/domain/packs/packs'
import page from '../page.module.css'
import styles from './ProfileForm.module.css'

// Normalized form values: crop_types is always string[] (never undefined) in the form.
// The schema uses .optional().default([]) for API flexibility, but UI always has []
type ProfileFormValues = Required<Pick<HtxProfileUpdateInput, 'name' | 'address' | 'crop_types'>> &
  Omit<HtxProfileUpdateInput, 'name' | 'address' | 'crop_types'>

interface ProfileFormProps {
  initialData: HtxProfile | null
}

export function ProfileForm({ initialData }: ProfileFormProps) {
  const router = useRouter()
  const [isEditing, setIsEditing] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [profileData, setProfileData] = useState<HtxProfile | null>(initialData)
  // No profile yet means no packs to read: keep the wording as it was before packs existed.
  const teaCooperative = !initialData || hasPack(initialData.enabledPacks ?? [], 'tea-core')

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ProfileFormValues>({
    // zodResolver type inference conflicts with react-hook-form strict mode — cast needed
    resolver: zodResolver(htxProfileUpdateSchema) as any,
    defaultValues: {
      name: initialData?.name ?? '',
      address: initialData?.address ?? '',
      contact_phone: initialData?.contact_phone ?? '',
      contact_email: initialData?.contact_email ?? '',
      crop_types: initialData?.crop_types ?? [],
      season_label: initialData?.season_label ?? '',
    },
  })
  
  // Dirty state checking
  React.useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isEditing && Object.keys(errors).length === 0) { // Or we can use formState.isDirty
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isEditing, errors])

  const onSubmit = async (data: ProfileFormValues) => {
    try {
      setIsSubmitting(true)
      
      // Clean up empty strings from crop_types array before submitting
      data.crop_types = data.crop_types.map(s => s.trim()).filter(Boolean)

      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })

      if (!res.ok) {
        // F6: Surface server error message when available
        const errorBody = await res.json().catch(() => null)
        const message = errorBody?.error?.message ?? 'Có lỗi xảy ra khi cập nhật thông tin'
        throw new Error(message)
      }

      // A3: Update form state from server response to reflect any server-side transforms
      const responseBody = await res.json()
      if (responseBody?.data) {
        setProfileData(responseBody.data)
        reset({
          name: responseBody.data.name ?? '',
          address: responseBody.data.address ?? '',
          contact_phone: responseBody.data.contact_phone ?? '',
          contact_email: responseBody.data.contact_email ?? '',
          crop_types: responseBody.data.crop_types ?? [],
          season_label: responseBody.data.season_label ?? '',
        })
      }

      toast.success('Cập nhật thông tin HTX thành công')
      setIsEditing(false)
      // Revalidate Server Component cache so UI reflects new data without full reload
      router.refresh()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Có lỗi xảy ra khi cập nhật thông tin'
      toast.error(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCancel = () => {
    reset()
    setIsEditing(false)
  }

  if (!profileData) {
    return <Card><p>Không tìm thấy thông tin HTX.</p></Card>
  }

  return (
    <Panel
      title="Hồ sơ Hợp tác xã"
      icon={<FileText size={20} />}
      className={page.panel}
      extra={!isEditing && <Button size="sm" onClick={() => setIsEditing(true)}><Pencil size={15} aria-hidden="true" /> Sửa</Button>}
    >
      <form onSubmit={handleSubmit(onSubmit)} className={styles.form}>
        <div className={styles.fieldWide}>
          <label htmlFor="name" className={styles.label}>Tên HTX <span aria-hidden="true">*</span></label>
          <Controller
            name="name"
            control={control}
            render={({ field }) => (
              <>
                {isEditing ? (
                  <input id="name" {...field} aria-required="true" aria-invalid={!!errors.name} aria-describedby={errors.name ? 'name-error' : undefined} className={styles.input} />
                ) : (
                  <div className={styles.value}>{field.value}</div>
                )}
              </>
            )}
          />
          {errors.name && <span id="name-error" className={styles.error}>{errors.name.message}</span>}
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Mã HTX</label>
          {/* htx_code is not editable — system-assigned identifier */}
          <div className={styles.value}>{profileData.htx_code}</div>
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Tổng diện tích (ha)</label>
          {/* total_area_ha is auto-calculated, not directly editable */}
          <div className={styles.value}>
            {profileData.total_area_ha != null
              ? `${profileData.total_area_ha.toLocaleString('vi-VN')} ha`
              : '-'}
          </div>
        </div>

        <div className={styles.fieldWide}>
          <label htmlFor="address" className={styles.label}>Địa chỉ <span aria-hidden="true">*</span></label>
          <Controller
            name="address"
            control={control}
            render={({ field }) => (
              <>
                {isEditing ? (
                  <input id="address" {...field} aria-required="true" aria-invalid={!!errors.address} aria-describedby={errors.address ? 'address-error' : undefined} className={styles.input} />
                ) : (
                  <div className={styles.value}>{field.value}</div>
                )}
              </>
            )}
          />
          {errors.address && <span id="address-error" className={styles.error}>{errors.address.message}</span>}
        </div>

        <div className={styles.fieldGroup}>
          {/* A2: aria-label for phone input so getByLabel works in tests */}
          <label htmlFor="contact_phone" className={styles.label}>Số điện thoại liên hệ</label>
          <Controller
            name="contact_phone"
            control={control}
            render={({ field: { value, ...rest } }) => (
              <>
                {isEditing ? (
                  <input id="contact_phone" {...rest} value={value ?? ''} className={styles.input} />
                ) : (
                  <div className={styles.value}><Phone size={17} aria-hidden="true" />{value || '-'}</div>
                )}
              </>
            )}
          />
          {/* E2: error display for contact_phone */}
          {errors.contact_phone && <span className={styles.error}>{errors.contact_phone.message}</span>}
        </div>

        <div className={styles.fieldGroup}>
          <label htmlFor="contact_email" className={styles.label}>Email liên hệ</label>
          <Controller
            name="contact_email"
            control={control}
            render={({ field: { value, ...rest } }) => (
              <>
                {isEditing ? (
                  <input id="contact_email" type="email" {...rest} value={value ?? ''} className={styles.input} />
                ) : (
                  <div className={styles.value}><Mail size={17} aria-hidden="true" />{value || '-'}</div>
                )}
              </>
            )}
          />
          {errors.contact_email && <span className={styles.error}>{errors.contact_email.message}</span>}
        </div>

        <div className={styles.fieldGroup}>
          <label htmlFor="season_label" className={styles.label}>Vụ mùa hiện tại</label>
          <Controller
            name="season_label"
            control={control}
            render={({ field: { value, ...rest } }) => (
              <>
                {isEditing ? (
                  <input id="season_label" {...rest} value={value ?? ''} className={styles.input} />
                ) : (
                  <div className={styles.value}><CalendarDays size={17} aria-hidden="true" />{value || '-'}</div>
                )}
              </>
            )}
          />
          {/* E3: error display for season_label */}
          {errors.season_label && <span className={styles.error}>{errors.season_label.message}</span>}
        </div>

        {/* A2: crop_types editable UI — comma-separated input */}
        <div className={styles.fieldGroup}>
          <label htmlFor="crop_types" className={styles.label}>Loại cây trồng</label>
          <Controller
            name="crop_types"
            control={control}
            render={({ field: { value, onChange } }) => (
              <>
                {isEditing ? (
                  <input
                    id="crop_types"
                    className={styles.input}
                    value={(value ?? []).join(', ')}
                    onChange={(e) =>
                      onChange(
                        e.target.value
                          .split(',')
                          .map((s) => s.trimStart())
                      )
                    }
                    placeholder={teaCooperative ? 'VD: Chè Trung du, Chè LDP1, Chè Kim Tuyên' : 'Các loại cách nhau bằng dấu phẩy'}
                  />
                ) : (
                  <div className={styles.value}><Sprout size={17} aria-hidden="true" />
                    {(value ?? []).length > 0 ? value!.join(', ') : '-'}
                  </div>
                )}
              </>
            )}
          />
          {errors.crop_types && <span className={styles.error}>{errors.crop_types.message}</span>}
        </div>

        {isEditing && (
          <div className={styles.actions}>
            <Button type="button" variant="ghost" onClick={handleCancel} disabled={isSubmitting}>Hủy</Button>
            <Button type="submit" isLoading={isSubmitting}>Lưu</Button>
          </div>
        )}
      </form>
    </Panel>
  )
}

// Copyright (c) 2026 OpenTea Developers
// Licensed under the MIT License. See LICENSE file in the project root for full license information.

'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { EDITABLE_ROLES as ROLE_OPTIONS } from './member-types';

interface InvitationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function InvitationModal({ isOpen, onClose, onSuccess }: InvitationModalProps) {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [roles, setRoles] = useState<string[]>(['farmer']);
  const [address, setAddress] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const resetForm = () => {
    clearTimeout(closeTimer.current);
    setFullName('');
    setPhone('');
    setPin('');
    setRoles(['farmer']);
    setAddress('');
    setErrorMsg('');
    setSuccessMsg('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName || !phone || !pin || roles.length === 0) return;

    setIsSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const res = await fetch('/api/members/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, phone, pin, roles, address }),
      });

      const json = await res.json();

      if (!res.ok) {
        throw new Error(json.error?.message || 'Đã có lỗi xảy ra');
      }

      setSuccessMsg(json.data?.message || 'Tạo tài khoản thành công!');

      onSuccess();
      closeTimer.current = setTimeout(() => {
        resetForm();
        onClose();
      }, 2000);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Đã có lỗi xảy ra khi tạo tài khoản.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedRoles = ROLE_OPTIONS.filter(r => roles.includes(r.value));
  const toggleRole = (value: string) =>
    setRoles(prev => (prev.includes(value) ? prev.filter(r => r !== value) : [...prev, value]));

  return (
    <Modal isOpen={isOpen} title="Thêm thành viên mới" size="sm"
      onClose={() => { if (!isSubmitting) { resetForm(); onClose(); } }}>
      <form onSubmit={handleSubmit} className="space-y-5">
        {errorMsg && (
          <div role="alert" className="p-3 text-sm text-danger bg-danger-subtle rounded-lg border border-danger/30">
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div role="status" className="p-3 text-sm text-primary bg-secondary rounded-lg border border-primary/30 font-medium">
            <Check size={16} className="inline-block mr-1" /> {successMsg}
          </div>
        )}


        {/* Roles */}
        <fieldset className="border-0 p-0 m-0" disabled={isSubmitting || !!successMsg}>
          <legend className="block text-sm font-semibold text-ink-secondary mb-1.5">
            Vai trò <span className="text-danger">*</span>
          </legend>
          {ROLE_OPTIONS.map(r => (
            <label key={r.value} className="flex min-h-[44px] items-center gap-2 text-sm text-foreground cursor-pointer">
              <input type="checkbox" checked={roles.includes(r.value)} onChange={() => toggleRole(r.value)} className="h-[18px] w-[18px] accent-[var(--primary)]" />
              {r.label}
            </label>
          ))}
          {selectedRoles.length > 0 ? (
            <p className="mt-1.5 text-xs text-ink-tertiary">{selectedRoles.map(r => r.description).join(' · ')}</p>
          ) : (
            <p role="alert" className="mt-1.5 text-xs text-danger">Chọn ít nhất một vai</p>
          )}
        </fieldset>

        {/* Full Name */}
        <div>
          <label htmlFor="invite-name" className="block text-sm font-semibold text-ink-secondary mb-1.5">
            Họ và tên <span className="text-danger">*</span>
          </label>
          <input id="invite-name"
            type="text" required value={fullName}
            onChange={e => setFullName(e.target.value)}
            placeholder="VD: Nguyễn Văn A"
            disabled={isSubmitting || !!successMsg}
            className="w-full px-3 py-2.5 bg-card border border-border rounded-lg text-sm text-foreground shadow-sm focus:ring-2 focus:ring-primary focus:border-primary disabled:bg-surface-sunken transition-colors outline-none"
          />
        </div>

        {/* Phone */}
        <div>
          <label htmlFor="invite-phone" className="block text-sm font-semibold text-ink-secondary mb-1.5">
            Số điện thoại <span className="text-ink-tertiary font-normal">(tên đăng nhập)</span> <span className="text-danger">*</span>
          </label>
          <input id="invite-phone"
            type="tel" required value={phone}
            onChange={e => setPhone(e.target.value)}
            placeholder="VD: 0912345678"
            disabled={isSubmitting || !!successMsg}
            className="w-full px-3 py-2.5 bg-card border border-border rounded-lg text-sm text-foreground shadow-sm focus:ring-2 focus:ring-primary focus:border-primary disabled:bg-surface-sunken transition-colors outline-none"
          />
        </div>

        {/* Password */}
        <div>
          <label htmlFor="invite-password" className="block text-sm font-semibold text-ink-secondary mb-1.5">
            Mật khẩu <span className="text-danger">*</span>
          </label>
          <input id="invite-password"
            type="text" required minLength={6} value={pin}
            onChange={e => setPin(e.target.value)}
            placeholder="Ít nhất 6 ký tự"
            disabled={isSubmitting || !!successMsg}
            className="w-full px-3 py-2.5 bg-card border border-border rounded-lg text-sm text-foreground shadow-sm focus:ring-2 focus:ring-primary focus:border-primary disabled:bg-surface-sunken transition-colors outline-none"
          />
          <p className="mt-1.5 text-xs text-ink-tertiary">
            Thành viên dùng SĐT + mật khẩu này để đăng nhập
          </p>
        </div>

        {/* Address (farmer only) */}
        {roles.includes('farmer') && (
          <div>
            <label htmlFor="invite-address" className="block text-sm font-semibold text-ink-secondary mb-1.5">
              Địa chỉ nông hộ
            </label>
            <input id="invite-address"
              type="text" value={address}
              onChange={e => setAddress(e.target.value)}
              placeholder="VD: Xóm Hồng Thái, xã Tân Cương"
              disabled={isSubmitting || !!successMsg}
              className="w-full px-3 py-2.5 bg-card border border-border rounded-lg text-sm text-foreground shadow-sm focus:ring-2 focus:ring-primary focus:border-primary disabled:bg-surface-sunken transition-colors outline-none"
            />
          </div>
        )}

        {/* Actions */}
        {!successMsg && (
          <div className="pt-6 mt-6 border-t border-border-subtle flex justify-end gap-3">
            <button
              type="button"
              onClick={() => { resetForm(); onClose(); }}
              disabled={isSubmitting}
              className="px-4 py-2 bg-muted text-ink-secondary rounded-lg font-medium hover:bg-border transition-colors disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !fullName || !phone || !pin || roles.length === 0}
              className="px-4 py-2 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
            >
              {isSubmitting ? 'Đang tạo...' : `Tạo tài khoản ${selectedRoles.map(r => r.label).join(', ')}`}
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}

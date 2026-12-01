// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** The fixed sentences that tell a sender how their draft ended (spec §4.5); the text of a plugin or a manager is passed in. */
export const REPLY_TEXT = {
  executed: (title: string) => `Đã ghi: ${title}`,
  rejected: (note: string) => `Không được duyệt: ${note}`,
  failed: (reason: string) => `Chưa ghi được: ${reason}`,
  stale: (reason: string) => `Không còn phù hợp: ${reason}`,
  expired: () => 'Đã hết hạn duyệt',
} as const

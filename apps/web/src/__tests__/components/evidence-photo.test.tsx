// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import React from 'react'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { EvidencePhoto } from '@/components/features/agent/EvidencePhoto'

const PROPOSAL_ID = '00000000-0000-0000-0000-000000000005'
const KEY = 'htx-1/intake/photo-1.jpg'
const PHOTO_URL = `/api/agent/proposals/${PROPOSAL_ID}/evidence-file?key=${encodeURIComponent(KEY)}`

/** `redirect: 'manual'` gives an opaque redirect for the 302 to the image; other answers come back readable. */
function answer(reply: { status?: number; type?: string }) {
  global.fetch = jest.fn(async () => ({ ok: (reply.status ?? 200) < 400 && reply.type !== 'opaqueredirect', status: reply.status ?? 0, type: reply.type ?? 'basic' })) as unknown as typeof fetch
}

describe('EvidencePhoto', () => {
  test('shows the image when the file is clean (302 to the photo)', async () => {
    answer({ status: 0, type: 'opaqueredirect' })
    render(<EvidencePhoto proposalId={PROPOSAL_ID} fileKey={KEY} />)

    const img = await screen.findByRole('img', { name: 'Ảnh đính kèm đề xuất' })
    expect(img).toHaveAttribute('src', PHOTO_URL)
    expect(global.fetch).toHaveBeenCalledWith(PHOTO_URL, expect.objectContaining({ redirect: 'manual' }))
  })

  test('says the scan is running while the file is pending (409)', async () => {
    answer({ status: 409 })
    render(<EvidencePhoto proposalId={PROPOSAL_ID} fileKey={KEY} />)

    expect(await screen.findByText('Đang quét ảnh')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  test('says the photo was quarantined (410)', async () => {
    answer({ status: 410 })
    render(<EvidencePhoto proposalId={PROPOSAL_ID} fileKey={KEY} />)

    expect(await screen.findByText('Ảnh đã bị cách ly')).toBeInTheDocument()
  })
})

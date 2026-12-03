// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DocumentView } from '@/components/features/document/DocumentView'
import { GenerateDocumentUploadUrlUseCase } from '@/application/document/generate-document-upload-url.usecase'

const metric = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!.querySelector('dd')
const documents = [
  { key: 'para/TC/Projects/report.pdf', name: 'report.pdf', size: 1024 },
  { key: 'para/TC/Projects/notes.pdf', name: 'notes.pdf', size: 512 },
  { key: 'para/TC/Projects/folder/', name: 'folder', isDir: true },
]

const uploadButtons = () => [screen.queryByRole('button', { name: 'Tải tài liệu lên' }), screen.queryByRole('button', { name: 'Thư mục mới' })]

beforeEach(() => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ data: { documents: [] } }))) as unknown as typeof fetch
})

test('the market reports entry reads the shared folder and offers no upload', async () => {
  render(<DocumentView htxCode="TC" />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(`/api/documents?path=${encodeURIComponent('para/TC/Projects/')}`))
  expect(uploadButtons().every(Boolean)).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Báo cáo thị trường' }))

  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(`/api/documents?path=${encodeURIComponent('para/Archives/Market_Reports/')}`))
  expect(uploadButtons()).toEqual([null, null])
})

test('officer summary counts only files and folders in the current filtered result', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { documents } }) })
  render(<DocumentView htxCode="TC" variant="officer" />)
  expect(screen.queryByText('Tài liệu đang hiển thị')).not.toBeInTheDocument()
  await screen.findByText('report.pdf')
  expect(metric('Tài liệu đang hiển thị')).toHaveTextContent('2')
  expect(metric('Thư mục đang hiển thị')).toHaveTextContent('1')
  expect(global.fetch).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByPlaceholderText('Tìm tài liệu, thư mục...'), { target: { value: 'report' } })
  await waitFor(() => expect(metric('Tài liệu đang hiển thị')).toHaveTextContent('1'))
  expect(metric('Thư mục đang hiển thị')).toHaveTextContent('0')
  expect(screen.getByRole('table')).toBeInTheDocument()
})

test('default document view has no officer summary', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { documents } }) })
  render(<DocumentView htxCode="TC" />)
  await screen.findByText('report.pdf')
  expect(screen.queryByText('Tài liệu đang hiển thị')).not.toBeInTheDocument()
  expect(uploadButtons().every(Boolean)).toBe(true)
})

test('a fallback response hides totals even when another request succeeded while it was pending', async () => {
  let resolveFirst!: (value: unknown) => void
  let resolveSecond!: (value: unknown) => void
  global.fetch = jest.fn()
    .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
    .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve }))
  render(<DocumentView htxCode="TC" variant="officer" />)
  fireEvent.change(screen.getByPlaceholderText('Tìm tài liệu, thư mục...'), { target: { value: 'report' } })
  await act(async () => { resolveFirst({ ok: true, json: async () => ({ data: { documents } }) }) })
  await act(async () => { resolveSecond({ ok: false }) })
  expect(screen.queryByText('Tài liệu đang hiển thị')).not.toBeInTheDocument()
})

test('officer summary never counts a failed load as live data', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: false })
  render(<DocumentView htxCode="TC" variant="officer" />)
  await waitFor(() => expect(screen.queryByText('Đang tải...')).not.toBeInTheDocument())
  expect(screen.queryByText('Tài liệu đang hiển thị')).not.toBeInTheDocument()
})

test('shows an error state, not sample files, when the documents API fails', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
  render(<DocumentView htxCode="TC" />)
  expect(await screen.findByText('Không tải được tài liệu. Vui lòng thử lại.')).toBeInTheDocument()
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Báo cáo thị trường' }))
  expect(await screen.findByText('Không tải được tài liệu. Vui lòng thử lại.')).toBeInTheDocument()
})

test('keeps the empty state for an empty folder', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { documents: [] } }) })
  render(<DocumentView htxCode="TC" />)
  expect(await screen.findByText('Không có tài liệu nào')).toBeInTheDocument()
})

// The grant is what the upload route answers: `{ data: <use case result> }`, built by the real use case.
async function realUploadGrant() {
  const port = { generateUploadUrl: async (key: string) => ({ url: 'https://storage.test/put?sig=1', key }) }
  const data = await new GenerateDocumentUploadUrlUseCase(port as never).execute({ fileName: 'a b.pdf', pathPrefix: 'para/TC/Projects/', htxCode: 'TC' })
  return { ok: true, json: async () => ({ data }) }
}

function mockApis(grant: unknown, put: unknown) {
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return grant
    if (init?.method === 'PUT') return put
    return { ok: true, json: async () => ({ data: { documents: [] } }) }
  }) as unknown as typeof fetch
}
const calls = (method: string) => (global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === method)

async function openUpload() {
  render(<DocumentView htxCode="TC" />)
  await screen.findByText('Không có tài liệu nào')
  fireEvent.click(screen.getByRole('button', { name: 'Tải tài liệu lên' }))
  const file = new File(['x'], 'a b.pdf', { type: 'application/pdf' })
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } })
  await act(async () => { fireEvent.submit(document.querySelector('input[type=file]')!.closest('form')!) })
}

async function createFolder() {
  render(<DocumentView htxCode="TC" />)
  await screen.findByText('Không có tài liệu nào')
  fireEvent.click(screen.getByRole('button', { name: 'Thư mục mới' }))
  fireEvent.change(screen.getByPlaceholderText('VD: Tai lieu 2026'), { target: { value: 'Docs' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tạo mới' })) })
}

test('upload PUTs the file to the uploadUrl the route answers', async () => {
  mockApis(await realUploadGrant(), { ok: true })
  await openUpload()
  await waitFor(() => expect(calls('PUT')).toHaveLength(1))
  expect(calls('PUT')[0][0]).toBe('https://storage.test/put?sig=1')
  expect(screen.queryByText('Không nhận được URL tải lên')).not.toBeInTheDocument()
})

test('upload shows an error when the upload URL request fails', async () => {
  mockApis({ ok: false, json: async () => ({ error: 'Unauthorized' }) }, { ok: true })
  await openUpload()
  expect(await screen.findByText('Không thể tạo URL tải lên')).toBeInTheDocument()
  expect(calls('PUT')).toHaveLength(0)
})

test('upload shows an error when the PUT to storage fails', async () => {
  mockApis(await realUploadGrant(), { ok: false })
  await openUpload()
  expect(await screen.findByText('Tải lên thất bại')).toBeInTheDocument()
})

test('new folder PUTs the marker to the uploadUrl the route answers and closes', async () => {
  mockApis(await realUploadGrant(), { ok: true })
  await createFolder()
  await waitFor(() => expect(calls('PUT')).toHaveLength(1))
  expect(calls('PUT')[0][0]).toBe('https://storage.test/put?sig=1')
  await waitFor(() => expect(screen.queryByText('Tạo thư mục mới')).not.toBeInTheDocument())
})

test('new folder shows an error and stays open when the upload URL request fails', async () => {
  mockApis({ ok: false, json: async () => ({ error: 'Internal Server Error' }) }, { ok: true })
  await createFolder()
  expect(await screen.findByText('Không thể tạo thư mục. Vui lòng thử lại.')).toBeInTheDocument()
  expect(screen.getByText('Tạo thư mục mới')).toBeInTheDocument()
})

test('new folder shows an error when the PUT to storage fails', async () => {
  mockApis(await realUploadGrant(), { ok: false })
  await createFolder()
  expect(await screen.findByText('Không thể tạo thư mục. Vui lòng thử lại.')).toBeInTheDocument()
})

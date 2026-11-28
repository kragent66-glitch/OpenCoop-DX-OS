/** @jest-environment node */
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { ChatbotUseCase } from '@/application/chatbot/ChatbotUseCase'
import { canUseChatMode } from '@/domain/chatbot/chat-access'

const create = jest.fn()
jest.mock('openai', () => {
  class APIError extends Error { constructor(readonly status: number) { super(`status ${status}`) } }
  return { __esModule: true, default: class { static APIError = APIError; chat = { completions: { create: (...a: unknown[]) => create(...a) } } } }
})

const snapshot = { htxCode: 'TC', htxName: 'HTX TC', asOfVi: '2026-11-29', summaryTextVi: 'Búp tươi hôm nay: 142,5 kg.', sources: ['Bảng điều hành HTX'] }
const snapshots = { loadSnapshot: jest.fn() }
const persist = jest.fn().mockResolvedValue(undefined)
const history = { persistMessage: persist, getHistory: jest.fn(), getSessions: jest.fn() }
const build = () => new ChatbotUseCase(undefined, history, undefined, async () => 'tok', 'TC', undefined, snapshots)

async function lines(stream: ReadableStream) {
  const reader = stream.getReader()
  const out: string[] = []
  for (let r = await reader.read(); !r.done; r = await reader.read()) out.push(new TextDecoder().decode(r.value))
  return out.join('').trim().split('\n').map(l => JSON.parse(l))
}

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.GROQ_API_KEY
  process.env.CORE_GATEWAY_URL = 'http://gateway'
  snapshots.loadSnapshot.mockResolvedValue(snapshot)
})

describe('cooperative chat mode', () => {
  it('sends the grounded reply whole, without think blocks or invented numbers', async () => {
    create.mockResolvedValue({ choices: [{ message: { content: '<think>x 99</think>Hôm nay cân 142,5 kg. Lãi 888 triệu.' } }] })
    const out = await lines(await build().execute('hôm nay cân bao nhiêu', [], 'u1', 's1', 'cooperative'))
    expect(create.mock.calls[0][0].stream).toBe(false)
    expect(out[0]).toEqual({ text: 'Hôm nay cân 142,5 kg.' })
    expect(out[1]).toMatchObject({ done: true, sources: ['Bảng điều hành HTX'] })
    expect(persist).toHaveBeenCalledWith('s1', 'u1', 'assistant', 'Hôm nay cân 142,5 kg.', 'cooperative', ['Bảng điều hành HTX'])
  })

  it('answers with the snapshot and says the model is down when the model fails', async () => {
    create.mockRejectedValue(new Error('ollama down'))
    const out = await lines(await build().execute('hi', [], undefined, undefined, 'cooperative'))
    expect(out[0].text).toContain('Mô hình AI hiện không khả dụng')
    expect(out[0].text).toContain('142,5 kg')
  })

  it('reports an error line when the HTX has no snapshot', async () => {
    snapshots.loadSnapshot.mockResolvedValue(null)
    const out = await lines(await build().execute('hi', [], undefined, undefined, 'cooperative'))
    expect(out[0]).toMatchObject({ error: true })
  })
})

describe('chat mode access', () => {
  it('gives the accountant the cooperative mode only', () => {
    expect(canUseChatMode('accountant', 'cooperative')).toBe(true)
    expect(canUseChatMode('accountant', 'market')).toBe(false)
    expect(canUseChatMode('accountant', 'technical')).toBe(false)
    expect(canUseChatMode('manager', 'market')).toBe(true)
    expect(canUseChatMode('officer', 'cooperative')).toBe(true)
    expect(canUseChatMode('farmer', 'cooperative')).toBe(false)
  })
})

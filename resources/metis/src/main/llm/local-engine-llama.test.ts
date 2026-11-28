import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskStart } from '@shared/ipc'
import type { StreamOptions } from './shared'

vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))
vi.mock('./local-models', () => ({
  modelPaths: vi.fn(() => ({ dir: '/m', gguf: '/m/model.gguf', mmproj: '/m/mmproj.gguf', ctxSize: 4096, parallel: 1 })),
  verifyIntegrity: vi.fn(async () => {})
}))
vi.mock('./local-runtime', () => ({
  getState: vi.fn(() => 'stopped'),
  getActiveModelKey: vi.fn(() => null),
  start: vi.fn(async () => {}),
  baseURL: vi.fn(() => 'http://127.0.0.1:1111/v1'),
  sessionKey: vi.fn(() => 'llama-session-key'),
  markActivity: vi.fn(),
  beginStream: vi.fn(),
  endStream: vi.fn(),
  activeStreams: vi.fn(() => 0),
  prewarm: vi.fn(),
  activeSlotTokens: vi.fn(() => 4096)
}))
vi.mock('./fm-runtime', () => ({
  FM_SYSTEM_MODEL: 'system',
  disabledByEnv: vi.fn(() => false),
  supported: vi.fn(() => true),
  getState: vi.fn(() => 'stopped'),
  probeAvailability: vi.fn(async () => ({ available: true, reason: null })),
  start: vi.fn(async () => {}),
  baseURL: vi.fn(() => 'http://127.0.0.1:9999/v1'),
  markActivity: vi.fn(),
  beginStream: vi.fn(),
  endStream: vi.fn(),
  activeStreams: vi.fn(() => 0),
  prewarm: vi.fn(),
  stop: vi.fn()
}))
vi.mock('./openai', () => ({ streamOpenAI: vi.fn(() => ({ abort: vi.fn() })) }))

import * as fmRuntime from './fm-runtime'
import { appleEngineStatus, pickLocalEngine, streamLocal } from './local'
import { streamOpenAI } from './openai'

const fm = vi.mocked(fmRuntime)
const streamOpenAIMock = vi.mocked(streamOpenAI)

beforeEach(() => {
  vi.clearAllMocks()
  fm.supported.mockReturnValue(true)
  fm.probeAvailability.mockResolvedValue({ available: true, reason: null })
})

describe('Métis Local stays on llama-server', () => {
  it('does not select the Apple engine when that engine is available', async () => {
    expect(await pickLocalEngine('suggest')).toBe('llama')
    expect(await pickLocalEngine('summary', 3_000, 512)).toBe('llama')
    expect(await pickLocalEngine('vision')).toBe('llama')
    expect(fm.probeAvailability).not.toHaveBeenCalled()
    expect(fm.start).not.toHaveBeenCalled()
    expect(await appleEngineStatus()).toBe('unsupported')
  })

  it('streams a suggestion through llama-server even if the Apple probe would succeed', async () => {
    streamLocal({
      providerId: 'local',
      kind: 'local',
      apiKey: '',
      model: 'qwen3.5-0.8b',
      temperature: 0.2,
      system: 'sys',
      req: { mode: 'suggest', history: [], prompt: 'p' } as unknown as AskStart,
      handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    } as StreamOptions)
    await vi.waitFor(() => expect(streamOpenAIMock).toHaveBeenCalled())
    expect(streamOpenAIMock.mock.calls[0][0].baseURL).toBe('http://127.0.0.1:1111/v1')
    expect(fm.start).not.toHaveBeenCalled()
  })
})

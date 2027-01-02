import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import { listMeetingExtractions } from './store'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { brainBackfillProgress, enqueueIngest } from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

vi.mock('electron')

// A reply that names the kind of call: with none, the meeting is kept out of the second brain until it is classified.
const READABLE = JSON.stringify({ call_type: { category: 'internal', source: 'model', confidence: 0.9 } })

const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

describe('reading a saved meeting starts on the cheapest model', () => {
  let userData: string
  let meetingsFolder: string
  let restoreSpeechReadPolicy: () => void = () => {}
  let replies: string[]

  const respond = (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    const reply = replies.shift() ?? READABLE
    queueMicrotask(() => {
      opts.handlers.onDelta(reply)
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  }
  const askedModels = (): string[] => createStreamMock.mock.calls.map((c) => (c[0] as StreamOptions).model)

  const read = async (): Promise<void> => {
    enqueueIngest(join(meetingsFolder, 'a.md'))
    await vi.waitFor(() => expect(listMeetingExtractions(getSettings())).toHaveLength(1), { timeout: 15_000 })
    await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 15_000 })
    await settleBrainWritesForTests()
  }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-cheap-test-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'asktoto-cheap-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({ meetingsFolder, provider: 'anthropic', providerModels: {} })
    setApiKey('anthropic', 'fake-anthropic-key')
    replies = []
    createStreamMock.mockReset()
    createStreamMock.mockImplementation(respond)
    writeFileSync(join(meetingsFolder, 'a.md'), '---\ndate: 2026-01-01\n---\nAlpha content.', 'utf8')
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    restoreSpeechReadPolicy()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(meetingsFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('asks the cheap model only', async () => {
    await read()
    expect(askedModels()).toEqual(['claude-haiku-5-5'])
  })

  it('steps up once when the cheap reply is unreadable', async () => {
    replies = ['not json']
    await read()
    expect(askedModels()).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6'])
  })

  it('asks only the step-up model when the meeting talks money', async () => {
    writeFileSync(join(meetingsFolder, 'a.md'), '---\ndate: 2026-01-01\n---\nIt costs 48,000 euros.', 'utf8')
    await read()
    expect(askedModels()).toEqual(['claude-sonnet-5-6'])
  })

  it('keeps today route when the cheap model does not answer', async () => {
    createStreamMock.mockImplementationOnce((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
      queueMicrotask(() => opts.handlers.onError('529 overloaded'))
      return { abort: () => {} }
    })
    await read()
    expect(askedModels()).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6'])
  })

  it('still fails over to another provider on the default route', async () => {
    setApiKey('openai', 'fake-openai-key')
    const down = (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
      queueMicrotask(() => opts.handlers.onError('503 unavailable'))
      return { abort: () => {} }
    }
    createStreamMock.mockImplementationOnce(down).mockImplementationOnce(down)
    await read()
    const asked = createStreamMock.mock.calls.map((c) => (c[0] as StreamOptions).providerId)
    expect(asked).toEqual(['anthropic', 'anthropic', 'openai'])
  })

  it('uses the model the person picked', async () => {
    setSettings({ providerModels: { anthropic: 'claude-sonnet-4-6' } })
    await read()
    expect(askedModels()).toEqual(['claude-sonnet-4-6'])
  })
})

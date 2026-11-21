// While the stored profile holds an on-device choice, the one client every createStream call walks through
// refuses before any strategy runs: screen check, ingest and recap next candidates, translation, every ask.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { AskStart } from '@shared/ipc'
import { LOCAL_ONLY_ASK_UNAVAILABLE } from '@shared/intelligence-pass'
import { ON_DEVICE_CHOICES, writeStoredProfile } from './brain/__fixtures__/stored-on-device-profile'
import type { StreamOptions } from './llm/shared'

vi.mock('electron')
vi.mock('./auth', () => ({ authStatus: () => ({ email: null, name: null }) }))
vi.mock('./logger', () => ({ auditLog: vi.fn(), mainLog: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const strategies = vi.hoisted(() => {
  const handle = () => ({ abort: () => undefined })
  return {
    cli: vi.fn(handle),
    dust: vi.fn(handle),
    anthropic: vi.fn(handle),
    openai: vi.fn(handle),
    operator: vi.fn(handle)
  }
})
vi.mock('./llm/cli', () => ({ streamCli: strategies.cli }))
vi.mock('./llm/dust', () => ({ streamDust: strategies.dust }))
vi.mock('./llm/anthropic', () => ({ streamAnthropic: strategies.anthropic }))
vi.mock('./llm/openai', () => ({ streamOpenAI: strategies.openai }))
vi.mock('./llm/operator-ask', () => ({ streamOperatorAsk: strategies.operator }))

import { createStream, dispatchStream } from './llm'

const sent = (): number => Object.values(strategies).reduce((n, fn) => n + fn.mock.calls.length, 0)

const options = (over: Partial<StreamOptions>): StreamOptions =>
  ({
    providerId: 'anthropic',
    kind: 'anthropic',
    apiKey: 'key',
    model: 'm',
    temperature: 0,
    system: '',
    // The shape of the Settings screen check: a vision request carrying a captured frame.
    req: { id: 'x', mode: 'vision', prompt: 'what is on screen', image: 'b64', history: [] } as AskStart,
    handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() },
    ...over
  }) as StreamOptions

describe('dispatchStream and createStream with an on-device choice held', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-llm-guard-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const fn of Object.values(strategies)) fn.mockClear()
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const kinds: Array<[string, Partial<StreamOptions>]> = [
    ['an API key provider', { kind: 'anthropic' }],
    ['an OpenAI-compatible provider', { kind: 'openai', providerId: 'openai' }],
    ['a CLI', { kind: 'cli', providerId: 'claude-cli' }],
    ['Dust', { kind: 'dust', providerId: 'dust' }],
    ['the Operator route', { viaOperator: true }]
  ]

  it.each(kinds)('refuses %s on a microtask, never calling a strategy', async (_name, over) => {
    writeStoredProfile(userData, ON_DEVICE_CHOICES['local summaries'])
    const o = options(over)

    const handle = dispatchStream(o)
    expect(sent()).toBe(0)
    await Promise.resolve()

    expect(o.handlers.onError).toHaveBeenCalledTimes(1)
    expect(vi.mocked(o.handlers.onError).mock.calls[0]![0]).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
    expect(sent()).toBe(0)
    expect(() => handle.abort()).not.toThrow()
  })

  it.each(
    Object.keys(ON_DEVICE_CHOICES) as Array<keyof typeof ON_DEVICE_CHOICES>
  )('createStream reports the refusal for %s and starts no strategy', async (choice) => {
    writeStoredProfile(userData, ON_DEVICE_CHOICES[choice])
    const o = options({})

    createStream(o)
    await vi.waitFor(() => expect(o.handlers.onError).toHaveBeenCalled())

    expect(vi.mocked(o.handlers.onError).mock.calls[0]![0]).toContain('Métis did not send your question')
    expect(vi.mocked(o.handlers.onError).mock.calls[0]![0]).toContain('Use Company AI instead in Settings')
    expect(sent()).toBe(0)
  })

  it('refuses when the stored profile cannot be read', async () => {
    writeFileSync(join(userData, 'settings.json'), '{ not json', 'utf8')
    const o = options({})

    dispatchStream(o)
    await Promise.resolve()

    expect(o.handlers.onError).toHaveBeenCalledTimes(1)
    expect(sent()).toBe(0)
  })

  it('reaches the strategy for an ordinary profile', () => {
    writeStoredProfile(userData, {})
    const o = options({})

    dispatchStream(o)

    expect(strategies.anthropic).toHaveBeenCalledTimes(1)
    expect(o.handlers.onError).not.toHaveBeenCalled()
  })

  it('reads the choice again on every call: a choice made between two asks stops the second', async () => {
    writeStoredProfile(userData, {})
    dispatchStream(options({}))
    expect(strategies.anthropic).toHaveBeenCalledTimes(1)

    writeStoredProfile(userData, ON_DEVICE_CHOICES['local routing'])
    const second = options({})
    dispatchStream(second)
    await Promise.resolve()

    expect(strategies.anthropic).toHaveBeenCalledTimes(1)
    expect(second.handlers.onError).toHaveBeenCalledTimes(1)
  })
})

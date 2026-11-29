import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand } from '@shared/dictation-hud'
import type { DictationStatus } from '@shared/dictation-status'
import { createDictationCaptureHost, type HudPort } from './capture-host'

const status = (state: DictationStatus['state']): DictationStatus => ({
  revision: 1,
  state,
  message: null,
  enabled: true,
  shortcut: 'running'
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup(
  over: {
    granted?: boolean
    ready?: boolean
    mic?: 'granted' | 'denied'
    micAccess?: () => Promise<'granted' | 'denied'>
  } = {}
) {
  const warm = vi.fn()
  const failed = vi.fn()
  const sent: DictationHudCommand[] = []
  const calls: string[] = []
  const hud: HudPort = {
    ready: () => over.ready ?? true,
    send: (command) => void sent.push(command),
    show: () => void calls.push('show'),
    hide: () => void calls.push('hide'),
    onEvent: () => () => undefined,
    dispose: () => undefined
  }
  const host = createDictationCaptureHost({
    hud,
    transcribe: async () => 'hello',
    micAccess: over.micAccess ?? (async () => over.mic ?? 'granted'),
    micGranted: over.granted === false ? () => false : () => true,
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: () => Date.now(),
    warm
  })
  host.attach({ capturing: vi.fn(), failed, transcript: vi.fn(), nothing: vi.fn(), abandon: vi.fn() })
  return { host, sent, warm, calls, sink: { failed } }
}

describe('early arm of the capture host', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('arm tells the HUD to start opening the microphone, and the host is not busy for it', () => {
    const t = setup()
    t.host.arm?.()
    expect(t.sent).toEqual([{ type: 'arm' }])
    expect(t.host.armed?.()).toBe(true)
    expect(t.host.busy()).toBe(false)
  })

  it('disarm cancels it once; a second disarm says nothing', () => {
    const t = setup()
    t.host.arm?.()
    t.host.disarm?.()
    t.host.disarm?.()
    expect(t.sent).toEqual([{ type: 'arm' }, { type: 'disarm' }])
    expect(t.host.armed?.()).toBe(false)
  })

  it('arming twice sends one command', () => {
    const t = setup()
    t.host.arm?.()
    t.host.arm?.()
    expect(t.sent).toEqual([{ type: 'arm' }])
  })

  it('never arms without a microphone permission already granted (it must not raise a prompt)', () => {
    const t = setup({ granted: false })
    t.host.arm?.()
    expect(t.sent).toEqual([])
    expect(t.host.armed?.()).toBe(false)
  })

  it('arms while the page is still loading so the first key creates the hidden HUD', () => {
    const t = setup({ ready: false })
    t.host.arm?.()
    expect(t.sent).toEqual([{ type: 'arm' }])
    expect(t.host.armed?.()).toBe(true)
    expect(t.warm).toHaveBeenCalledTimes(1)
  })

  it('keeps that hidden HUD through the key-down idle, and hides it once the arm is cancelled', () => {
    const t = setup({ ready: false })
    t.host.arm?.()
    t.host.show(status('idle'))
    expect(t.calls).not.toContain('hide')
    t.host.disarm?.()
    expect(t.calls).toContain('hide')
    t.host.show(status('idle'))
    expect(t.calls.at(-1)).toBe('hide')
  })

  it('never arms while a turn holds the host', async () => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    t.sent.length = 0
    t.host.arm?.()
    expect(t.sent).toEqual([])
  })

  it('renews the HUD arm while permission is still being checked, so the microphone is not closed first', async () => {
    let grant: (value: 'granted' | 'denied') => void = () => undefined
    const t = setup({
      micAccess: () =>
        new Promise((resolve) => {
          grant = resolve
        })
    })
    t.host.arm?.()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(t.sent.filter((command) => command.type === 'arm').length).toBeGreaterThan(1)
    expect(t.sent.some((command) => command.type === 'disarm')).toBe(false)
    grant('granted')
    await flush()
    expect(t.sent.some((command) => command.type === 'open')).toBe(true)
    expect(t.sent.some((command) => command.type === 'disarm')).toBe(false)
    const arms = t.sent.filter((command) => command.type === 'arm').length
    await vi.advanceTimersByTimeAsync(3_000)
    expect(t.sent.filter((command) => command.type === 'arm').length).toBe(arms)
  })

  it('a denied permission after the key-down arm tells the HUD to close the microphone', async () => {
    const t = setup({ mic: 'denied' })
    t.host.arm?.()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    expect(t.sent).toContainEqual({ type: 'disarm' })
    expect(t.sink.failed).toHaveBeenCalledWith('turn-1', 'microphone_denied')
  })

  it('a turn that begins takes the arm over: its open is the next command and a later disarm is silent', async () => {
    const t = setup()
    t.host.arm?.()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    expect(t.sent).toEqual([
      { type: 'arm' },
      { type: 'arm' },
      { type: 'open', turnId: 'turn-1', maxMs: 15_000, warmMs: 0 }
    ])
    expect(t.host.armed?.()).toBe(false)
    t.host.disarm?.()
    expect(t.sent).toHaveLength(3)
  })

  it('refreshes the HUD the moment a turn takes over an arm that is about to expire', () => {
    const t = setup({ micAccess: () => new Promise(() => undefined) })
    t.host.arm?.()
    vi.advanceTimersByTime(1_900)
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    expect(t.sent.filter((command) => command.type === 'arm')).toHaveLength(2)
    expect(t.sent.some((command) => command.type === 'disarm')).toBe(false)
    const arms = t.sent.filter((command) => command.type === 'arm').length
    vi.advanceTimersByTime(100)
    expect(t.sent.filter((command) => command.type === 'arm').length).toBe(arms)
  })

  it('a refused dictation start cannot leave the microphone open: the arm expires on its own', () => {
    const t = setup()
    t.host.arm?.()
    vi.advanceTimersByTime(5_000)
    expect(t.sent).toEqual([{ type: 'arm' }, { type: 'disarm' }])
    expect(t.host.armed?.()).toBe(false)
  })

  it('dispose drops the arm without a command of its own beyond release', () => {
    const t = setup()
    t.host.arm?.()
    t.host.dispose()
    expect(t.host.armed?.()).toBe(false)
    vi.advanceTimersByTime(5_000)
    expect(t.sent.filter((c) => c.type === 'disarm')).toEqual([])
  })
})

describe('recognizer warm-up from the key', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('an early arm starts the recognizer loading, so a first dictation does not wait for it after the key goes up', () => {
    const t = setup()
    t.host.arm?.()
    expect(t.warm).toHaveBeenCalledTimes(1)
  })

  it('a turn that begins without an arm warms it too', () => {
    const t = setup()
    t.host.begin({ turnId: 't1', maxMs: 15_000 })
    expect(t.warm).toHaveBeenCalledTimes(1)
  })

  it('an arm that cannot happen (no permission yet) warms nothing', () => {
    const t = setup({ granted: false })
    t.host.arm?.()
    expect(t.warm).not.toHaveBeenCalled()
  })

  it('a throwing warm-up never reaches the key path', () => {
    const t = setup()
    t.warm.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(() => t.host.arm?.()).not.toThrow()
    expect(t.sent).toEqual([{ type: 'arm' }])
  })

  it('keepArm renews the expiry and tells the HUD, so a press that is still pending is not dropped at two seconds', () => {
    const t = setup()
    t.host.arm?.()
    vi.advanceTimersByTime(1_500)
    t.host.keepArm?.()
    vi.advanceTimersByTime(1_500)
    expect(t.host.armed?.()).toBe(true)
    expect(t.sent.filter((c) => c.type === 'arm')).toHaveLength(2)
    vi.advanceTimersByTime(1_000)
    expect(t.host.armed?.()).toBe(false)
    expect(t.sent.at(-1)).toEqual({ type: 'disarm' })
  })

  it('keepArm with nothing armed does nothing', () => {
    const t = setup()
    t.host.keepArm?.()
    expect(t.sent).toEqual([])
  })
})

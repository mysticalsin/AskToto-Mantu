import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand } from '@shared/dictation-hud'
import type { DictationStatus } from '@shared/dictation-status'
import { createDictationCaptureHost, type HudPort } from './capture-host'

const idle = (): DictationStatus => ({
  revision: 1,
  state: 'idle',
  message: null,
  enabled: true,
  shortcut: 'running'
})

function setup() {
  const sent: DictationHudCommand[] = []
  const calls: string[] = []
  const hud: HudPort = {
    ready: () => false,
    send: (command) => void sent.push(command),
    show: () => void calls.push('show'),
    hide: () => void calls.push('hide'),
    onEvent: () => () => undefined,
    dispose: () => undefined
  }
  const host = createDictationCaptureHost({
    hud,
    transcribe: async () => '',
    micAccess: async () => 'granted',
    micGranted: () => true,
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: () => 0
  })
  host.attach({
    capturing: () => undefined,
    failed: () => undefined,
    transcript: () => undefined,
    nothing: () => undefined,
    abandon: () => undefined
  })
  return { host, sent, calls }
}

describe('cancelled arm destroys the hidden HUD', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows idle while the arm timer is set without hiding, then hides on disarm', () => {
    const t = setup()
    t.host.arm?.()
    t.host.show(idle())
    expect(t.calls).not.toContain('hide')
    t.host.disarm?.()
    expect(t.calls).toContain('hide')
    expect(t.sent).toEqual([{ type: 'arm' }, { type: 'disarm' }])
  })

  it('sends disarm and hides when the arm timer expires with no later show', () => {
    const t = setup()
    t.host.arm?.()
    vi.advanceTimersByTime(5_000)
    expect(t.sent).toContainEqual({ type: 'disarm' })
    expect(t.calls).toContain('hide')
  })

  it('does not hide when arm is taken over by begin', () => {
    const t = setup()
    t.host.arm?.()
    t.host.begin({ turnId: 't1', maxMs: 15_000 })
    expect(t.calls).not.toContain('hide')
  })

  it('hides once when disarm beats the arm timer', () => {
    const t = setup()
    t.host.arm?.()
    t.host.disarm?.()
    vi.advanceTimersByTime(5_000)
    expect(t.sent.filter((command) => command.type === 'disarm')).toHaveLength(1)
    expect(t.calls.filter((call) => call === 'hide')).toHaveLength(1)
  })
})

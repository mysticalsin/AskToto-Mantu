import { describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import { createDictationCaptureHost, type HudPort } from './capture-host'

function setup(over: { ready?: boolean } = {}) {
  const sent: DictationHudCommand[] = []
  let listener: ((event: DictationHudEvent) => void) | null = null
  const hud: HudPort = {
    ready: () => over.ready ?? true,
    send: (command) => void sent.push(command),
    show: () => undefined,
    hide: () => undefined,
    onEvent: (l) => {
      listener = l
      return () => undefined
    },
    dispose: () => undefined
  }
  const host = createDictationCaptureHost({
    hud,
    transcribe: async () => 'hello',
    micAccess: async () => 'granted',
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: () => Date.now()
  })
  host.attach({ capturing: vi.fn(), failed: vi.fn(), transcript: vi.fn(), nothing: vi.fn(), abandon: vi.fn() })
  return { host, sent, emit: (e: DictationHudEvent) => listener?.(e) }
}

describe('dictation sounds reach the HUD', () => {
  it('tells the HUD whether to play cues, once per change', () => {
    const t = setup()
    t.host.configure({ enabled: true, warmMs: 0, cues: true })
    t.host.configure({ enabled: true, warmMs: 0, cues: true })
    t.host.configure({ enabled: true, warmMs: 0, cues: false })
    expect(t.sent.filter((c) => c.type === 'cues')).toEqual([
      { type: 'cues', enabled: true },
      { type: 'cues', enabled: false }
    ])
  })

  it('a host that is told nothing about cues keeps them off', () => {
    const t = setup()
    t.host.configure({ enabled: true, warmMs: 0 })
    expect(t.sent.filter((c) => c.type === 'cues')).toEqual([])
  })

  it('repeats the choice when the HUD page (re)loads, so a reloaded window is not silently silent or noisy', () => {
    const t = setup()
    t.host.configure({ enabled: true, warmMs: 0, cues: true })
    t.sent.length = 0
    t.emit({ type: 'ready' })
    expect(t.sent).toEqual([{ type: 'cues', enabled: true }])
  })
})

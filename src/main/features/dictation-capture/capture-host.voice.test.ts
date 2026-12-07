import { describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand } from '@shared/dictation-hud'
import { createDictationCaptureHost, type HudPort } from './capture-host'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup() {
  const sent: DictationHudCommand[] = []
  const hud: HudPort = {
    ready: () => true,
    send: (command) => void sent.push(command),
    show: () => undefined,
    hide: () => undefined,
    onEvent: () => () => undefined,
    dispose: () => undefined
  }
  const escape = { register: vi.fn(() => true), unregister: vi.fn() }
  const host = createDictationCaptureHost({
    hud,
    transcribe: async () => 'hello',
    micAccess: async () => 'granted',
    micGranted: () => true,
    escape,
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: () => Date.now()
  })
  host.attach({ capturing: vi.fn(), failed: vi.fn(), transcript: vi.fn(), nothing: vi.fn(), abandon: vi.fn() })
  host.configure({ enabled: true, warmMs: 8_000 })
  return { host, sent, escape }
}

describe('capture host: per-turn warm hold and a held Escape', () => {
  it('a turn that asks for no warm hold opens with warmMs 0, and a normal turn keeps the configured hold', async () => {
    const a = setup()
    a.host.begin({ turnId: 't1', maxMs: 1000, warm: false })
    await flush()
    expect(a.sent.find((c) => c.type === 'open')).toMatchObject({ warmMs: 0 })
    const b = setup()
    b.host.begin({ turnId: 't2', maxMs: 1000 })
    await flush()
    expect(b.sent.find((c) => c.type === 'open')).toMatchObject({ warmMs: 8_000 })
  })

  it('escape(true) takes the key once, escape(false) gives it back once', () => {
    const t = setup()
    t.host.escape?.(true)
    t.host.escape?.(true)
    expect(t.escape.register).toHaveBeenCalledTimes(1)
    t.host.escape?.(false)
    t.host.escape?.(false)
    expect(t.escape.unregister).toHaveBeenCalledTimes(1)
  })
})

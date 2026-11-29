import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationStatus } from '@shared/dictation-status'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import type { DictationCaptureSink } from '../dictation'
import { RECOGNIZE_TIMEOUT_MS, createDictationCaptureHost, type HudPort } from './capture-host'
import type { DictationCloudBroker } from './dictation-broker'

const status = (state: DictationStatus['state'], message: string | null = null): DictationStatus => ({
  revision: 1,
  state,
  message,
  enabled: true,
  shortcut: 'running'
})

const frame = (n = 4096, v = 0.2): Float32Array<ArrayBuffer> => new Float32Array(n).fill(v)
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup(
  over: {
    mic?: 'granted' | 'denied'
    ready?: boolean
    text?: string | Error
    escapeOk?: boolean
    transcribe?: (pcm: Float32Array) => Promise<string>
    broker?: DictationCloudBroker
  } = {}
) {
  const sent: DictationHudCommand[] = []
  const calls: string[] = []
  let listener: ((event: DictationHudEvent) => void) | null = null
  const hud: HudPort = {
    ready: () => over.ready ?? true,
    send: (command) => void sent.push(command),
    show: () => void calls.push('show'),
    hide: () => void calls.push('hide'),
    onEvent: (cb) => {
      listener = cb
      return () => {
        listener = null
      }
    },
    dispose: () => void calls.push('dispose')
  }
  const sink: DictationCaptureSink = {
    capturing: vi.fn(),
    failed: vi.fn(),
    transcript: vi.fn(),
    nothing: vi.fn(),
    abandon: vi.fn()
  }
  let escapeCb: (() => void) | null = null
  const escape = {
    register: vi.fn((cb: () => void) => {
      escapeCb = cb
      return over.escapeOk ?? true
    }),
    unregister: vi.fn(() => {
      escapeCb = null
    })
  }
  let foreground: string | null = 'com.example.editor'
  let focusCb: (() => void) | null = null
  const focus = {
    current: () => foreground,
    onChange: (cb: () => void) => {
      focusCb = cb
      return () => {
        focusCb = null
      }
    }
  }
  const transcribe = vi.fn(
    over.transcribe ??
      (async (pcm: Float32Array): Promise<string> => {
        void pcm
        if (over.text instanceof Error) throw over.text
        return over.text ?? 'hello world'
      })
  )
  const host = createDictationCaptureHost({
    hud,
    transcribe,
    micAccess: async () => over.mic ?? 'granted',
    escape,
    focus,
    now: () => Date.now(),
    broker: over.broker
  })
  host.attach(sink)
  return {
    host,
    sink,
    sent,
    calls,
    escape,
    transcribe,
    emit: (event: DictationHudEvent) => listener?.(event),
    pressEscape: () => escapeCb?.(),
    switchTo: (id: string | null) => {
      foreground = id
      focusCb?.()
    },
    listening: () => listener !== null,
    focusWatched: () => focusCb !== null
  }
}

/** Run a whole dictation up to the audio flowing. */
async function openTurn(t: ReturnType<typeof setup>, turnId = 'turn-1'): Promise<void> {
  t.host.begin({ turnId, maxMs: 15_000 })
  await flush()
  t.emit({ type: 'opened', turnId, warm: false })
}

describe('dictation cloud broker', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('does not open the microphone or invent speech when the broker is not configured', async () => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000, cloud: true })
    await flush()
    expect(t.sink.failed).toHaveBeenCalledWith('turn-1', 'broker_unconfigured')
    expect(t.sent.some((command) => command.type === 'open')).toBe(false)
    expect(t.transcribe).not.toHaveBeenCalled()
    expect(t.sink.transcript).not.toHaveBeenCalled()
  })

  it('shows a partial as soon as it arrives and commits the final line without a second recognizer', async () => {
    const pushes: number[] = []
    let onLine: (line: string) => void = () => undefined
    const handle = {
      push(samples: Float32Array) {
        pushes.push(samples.length)
        onLine('hel')
        onLine('hello there')
      },
      line: () => 'hello there',
      onLine(listener: (line: string) => void) {
        onLine = listener
      },
      finish: async () => ({ ok: true as const, text: 'hello there' }),
      cancel() {}
    }
    const t = setup({
      broker: {
        configured: () => true,
        open: async () => ({ ok: true, handle })
      }
    })
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000, cloud: true })
    await flush()
    t.emit({ type: 'opened', turnId: 'turn-1', warm: false })
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    expect(pushes).toEqual([4096])
    expect(t.sent.some((command) => command.type === 'partial' && command.text === 'hello there')).toBe(true)
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(t.transcribe).not.toHaveBeenCalled()
    expect(t.sink.transcript).toHaveBeenCalledWith('turn-1', 'hello there')
  })
})

describe('standalone capture host', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('opens the microphone in the HUD and reports capturing once audio is flowing', async () => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    expect(t.host.busy()).toBe(true)
    await flush()
    expect(t.sent).toEqual([{ type: 'open', turnId: 'turn-1', maxMs: 15_000, warmMs: 0 }])
    expect(t.sink.capturing).not.toHaveBeenCalled()
    t.emit({ type: 'opened', turnId: 'turn-1', warm: false })
    expect(t.sink.capturing).toHaveBeenCalledWith('turn-1')
  })

  it('a seal that counts a frame which never arrived still recognizes the audio that did', async () => {
    const t = setup({ text: 'kept the words' })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 1, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 4 })
    await flush()
    expect(t.transcribe).toHaveBeenCalledTimes(1)
    expect((t.transcribe.mock.calls[0] as [Float32Array])[0].length).toBe(8192)
    expect(t.sink.transcript).toHaveBeenCalledWith('turn-1', 'kept the words')
    expect(t.sink.nothing).not.toHaveBeenCalled()
  })

  it('audio that arrived before the turn cap elapsed is not cut down to the cap', async () => {
    const t = setup({ text: 'kept' })
    t.host.begin({ turnId: 'turn-1', maxMs: 1_000 })
    await flush()
    t.emit({ type: 'opened', turnId: 'turn-1', warm: true })
    const count = 65
    for (let i = 0; i < count; i++) {
      t.emit({ type: 'frame', turnId: 'turn-1', sequence: i, samples: frame(1024) })
    }
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: count })
    await flush()
    expect((t.transcribe.mock.calls[0] as [Float32Array])[0].length).toBe(count * 1024)
  })

  it('a recognizer that never answers releases the turn, and a late answer is not typed', async () => {
    let late: (text: string) => void = () => undefined
    const t = setup({
      transcribe: () =>
        new Promise<string>((resolve) => {
          late = resolve
        })
    })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(t.host.busy()).toBe(true)
    await vi.advanceTimersByTimeAsync(RECOGNIZE_TIMEOUT_MS - 1)
    expect(t.host.busy()).toBe(true)
    expect(t.sink.nothing).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.host.busy()).toBe(false)
    expect(t.sink.nothing).toHaveBeenCalledWith('turn-1', 'recognition_unavailable')
    expect(t.sink.transcript).not.toHaveBeenCalled()
    late('too late')
    await flush()
    expect(t.sink.transcript).not.toHaveBeenCalled()
  })

  it('seals on release, recognizes the audio once and hands the text to the session', async () => {
    const t = setup({ text: 'send the report' })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 1, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    expect(t.sent.at(-1)).toEqual({ type: 'seal', turnId: 'turn-1' })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 2 })
    await flush()
    expect(t.transcribe).toHaveBeenCalledTimes(1)
    expect((t.transcribe.mock.calls[0] as [Float32Array])[0].length).toBe(8192)
    expect(t.sink.transcript).toHaveBeenCalledWith('turn-1', 'send the report')
    expect(t.host.busy()).toBe(false)
  })

  it('a key released before the permission answer still opens first and seals second', async () => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    expect(t.sent).toEqual([])
    await flush()
    expect(t.sent.map((c) => c.type)).toEqual(['open', 'seal'])
  })

  it('reports no speech for empty text and for audio too short to be speech, without recognizing the short one', async () => {
    const empty = setup({ text: '' })
    await openTurn(empty)
    empty.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    empty.host.end({ turnId: 'turn-1', cancelled: false })
    empty.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(empty.sink.nothing).toHaveBeenCalledWith('turn-1', 'no_speech')

    const short = setup()
    await openTurn(short)
    short.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame(100) })
    short.host.end({ turnId: 'turn-1', cancelled: false })
    short.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(short.transcribe).not.toHaveBeenCalled()
    expect(short.sink.nothing).toHaveBeenCalledWith('turn-1', 'no_speech')
  })

  it('a recognizer that throws is "recognition unavailable", never a guess', async () => {
    const t = setup({ text: new Error('engine down') })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(t.sink.nothing).toHaveBeenCalledWith('turn-1', 'recognition_unavailable')
    expect(t.sink.transcript).not.toHaveBeenCalled()
  })

  it('never opens the microphone when the permission is denied, and says so', async () => {
    const t = setup({ mic: 'denied' })
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    expect(t.sent).toEqual([])
    expect(t.sink.failed).toHaveBeenCalledWith('turn-1', 'microphone_denied')
    expect(t.host.busy()).toBe(false)
  })

  it.each([
    ['denied', 'microphone_denied'],
    ['missing', 'device_missing'],
    ['busy', 'device_busy'],
    ['lost', 'device_lost'],
    ['unavailable', 'microphone_unavailable']
  ] as const)('a HUD failure "%s" becomes "%s" and frees the host', async (hudReason, reason) => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    t.emit({ type: 'failed', turnId: 'turn-1', reason: hudReason })
    expect(t.sink.failed).toHaveBeenCalledWith('turn-1', reason)
    expect(t.sent.at(-1)).toEqual({ type: 'cancel', turnId: 'turn-1' })
    expect(t.host.busy()).toBe(false)
  })

  it('fails the turn when the microphone does not open in time', async () => {
    const t = setup()
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.sink.failed).toHaveBeenCalledWith('turn-1', 'microphone_unavailable')
    expect(t.sent.at(-1)).toEqual({ type: 'cancel', turnId: 'turn-1' })
    expect(t.host.busy()).toBe(false)
  })

  it('seals with what it has when the HUD never confirms the seal', async () => {
    const t = setup({ text: 'still here' })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    await vi.advanceTimersByTimeAsync(1_600)
    await flush()
    expect(t.sink.transcript).toHaveBeenCalledWith('turn-1', 'still here')
  })

  it('cancel drops the audio: nothing is recognized and a late seal is ignored', async () => {
    const t = setup()
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: true })
    expect(t.sent.at(-1)).toEqual({ type: 'cancel', turnId: 'turn-1' })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    await flush()
    expect(t.transcribe).not.toHaveBeenCalled()
    expect(t.sink.transcript).not.toHaveBeenCalled()
    expect(t.host.busy()).toBe(false)
  })

  it('a cancel during recognition drops the text instead of delivering it', async () => {
    const t = setup({ text: 'too late' })
    await openTurn(t)
    t.emit({ type: 'frame', turnId: 'turn-1', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 1 })
    t.host.end({ turnId: 'turn-1', cancelled: true })
    await flush()
    expect(t.sink.transcript).not.toHaveBeenCalled()
    expect(t.sink.nothing).not.toHaveBeenCalled()
  })

  it('ignores a second begin while a turn holds the host, and events of other turns', async () => {
    const t = setup()
    await openTurn(t)
    t.host.begin({ turnId: 'turn-2', maxMs: 15_000 })
    await flush()
    expect(t.sent.filter((c) => c.type === 'open')).toHaveLength(1)
    t.emit({ type: 'frame', turnId: 'turn-2', sequence: 0, samples: frame() })
    t.host.end({ turnId: 'turn-1', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-1', frameCount: 0 })
    await flush()
    expect(t.transcribe).not.toHaveBeenCalled()
  })

  it('Escape abandons the turn while the status is starting, listening or thinking, and only then', () => {
    const t = setup()
    t.host.show(status('starting'))
    t.host.show(status('listening'))
    expect(t.escape.register).toHaveBeenCalledTimes(1)
    t.pressEscape()
    expect(t.sink.abandon).toHaveBeenCalledWith('escape')
    t.host.show(status('thinking'))
    expect(t.escape.register).toHaveBeenCalledTimes(1)
    t.host.show(status('inserting'))
    expect(t.escape.unregister).toHaveBeenCalled()
    t.host.show(status('done'))
    expect(t.escape.register).toHaveBeenCalledTimes(1)
  })

  it('does not keep the Escape key once the dictation is over, and never when the key could not be taken', () => {
    const t = setup({ escapeOk: false })
    t.host.show(status('listening'))
    expect(t.escape.register).toHaveBeenCalledTimes(1)
    t.host.show(status('idle'))
    t.host.show(status('listening'))
    expect(t.escape.register).toHaveBeenCalledTimes(2)
    expect(t.escape.unregister).not.toHaveBeenCalled()
  })

  it('gives the Escape key back when a dictation ends', () => {
    const t = setup()
    t.host.show(status('listening'))
    t.host.show(status('idle'))
    expect(t.escape.unregister).toHaveBeenCalledTimes(1)
  })

  it('abandons the turn when another app takes the focus, but not for the same app', async () => {
    const t = setup()
    await openTurn(t)
    t.switchTo('com.example.editor')
    expect(t.sink.abandon).not.toHaveBeenCalled()
    t.switchTo('com.example.browser')
    expect(t.sink.abandon).toHaveBeenCalledWith('focus')
  })

  it('stops watching the focus when the turn ends', async () => {
    const t = setup()
    await openTurn(t)
    expect(t.focusWatched()).toBe(true)
    t.host.end({ turnId: 'turn-1', cancelled: true })
    expect(t.focusWatched()).toBe(false)
  })

  it('shows the HUD with the status, hides it when idle or off, and says when it cannot show', () => {
    const t = setup()
    t.host.show(status('listening'))
    expect(t.calls).toContain('show')
    expect(t.sent.at(-1)).toEqual({ type: 'view', view: { state: 'listening', message: null } })
    t.host.show(status('failed', "Métis didn't hear anything."))
    expect(t.sent.at(-1)).toEqual({ type: 'view', view: { state: 'failed', message: "Métis didn't hear anything." } })
    t.host.show(status('idle'))
    expect(t.calls.at(-1)).toBe('hide')
    expect(setup({ ready: false }).host.canShow()).toBe(false)
    expect(t.host.canShow()).toBe(true)
  })

  it('keeps the microphone warm only when told to, and lets go when told to stop', async () => {
    const t = setup()
    t.host.configure({ enabled: true, warmMs: 8_000 })
    t.host.begin({ turnId: 'turn-1', maxMs: 15_000 })
    await flush()
    expect(t.sent[0]).toEqual({ type: 'open', turnId: 'turn-1', maxMs: 15_000, warmMs: 8_000 })
    t.host.end({ turnId: 'turn-1', cancelled: true })
    t.host.configure({ enabled: true, warmMs: 0 })
    expect(t.sent.at(-1)).toEqual({ type: 'release' })
  })

  it('dispose lets the microphone go, gives the Escape key back and closes the HUD', async () => {
    const t = setup()
    await openTurn(t)
    t.host.show(status('listening'))
    t.host.dispose()
    expect(t.sent.at(-1)).toEqual({ type: 'release' })
    expect(t.escape.unregister).toHaveBeenCalled()
    expect(t.calls).toContain('dispose')
    expect(t.listening()).toBe(false)
    expect(t.host.busy()).toBe(false)
  })
})

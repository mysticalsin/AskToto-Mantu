import { describe, expect, it } from 'vitest'
import { FIRST_PARTIAL_MS, FIRST_PARTIAL_SAMPLES } from '@shared/asr-latency'
import { WHISPER_WORKLET_SRC } from './whisper-worklet-src'

/**
 * First live partial. 640 ms is long enough for the speech-likeness gate to judge
 * (the gate fail-opens under 400 ms) and short enough that the first audio frame
 * is not held for the old 1.2 s fill. Silence and a steady bed still emit nothing.
 */
const SR = 16_000
const FRAME = 128

describe('first partial is faster and the gates still hold', () => {
  it('schedules the first partial at 640 ms, above the speech-likeness floor', () => {
    expect(FIRST_PARTIAL_MS).toBe(640)
    expect(FIRST_PARTIAL_MS).toBeGreaterThanOrEqual(400)
    expect(FIRST_PARTIAL_SAMPLES).toBe(Math.round(SR * 0.64))
    expect(WHISPER_WORKLET_SRC).toContain(`const PARTIAL_SAMPLES = ${FIRST_PARTIAL_SAMPLES}`)
  })

  it('emits one partial once the fill is speech, and not a moment earlier', () => {
    const messages: Array<{ audio?: Float32Array; partial?: boolean }> = []
    const worklet = instantiate(messages)
    feed(worklet, modulated(FIRST_PARTIAL_MS - 50))
    expect(messages).toHaveLength(0)
    feed(worklet, modulated(80))
    const partials = messages.filter((message) => message.partial === true)
    expect(partials).toHaveLength(1)
    expect(partials[0]?.audio?.length).toBeGreaterThanOrEqual(FIRST_PARTIAL_SAMPLES)
  })

  it('does not treat a quiet lead-in as the first caption', () => {
    const messages: Array<{ audio?: Float32Array; partial?: boolean }> = []
    const worklet = instantiate(messages)
    feed(worklet, concat(new Float32Array(Math.round(0.5 * SR)), modulated(FIRST_PARTIAL_MS - 50)))
    expect(messages.filter((message) => message.partial === true)).toHaveLength(0)
    feed(worklet, modulated(80))
    const partials = messages.filter((message) => message.partial === true)
    expect(partials).toHaveLength(1)
    expect(partials[0]?.audio?.length).toBeGreaterThanOrEqual(FIRST_PARTIAL_SAMPLES)
  })

  it('drops silence and a steady non-speech bed', () => {
    const silence: Array<{ audio?: Float32Array }> = []
    feed(instantiate(silence), new Float32Array(SR * 2))
    expect(silence).toHaveLength(0)

    const bed: Array<{ audio?: Float32Array }> = []
    feed(instantiate(bed), tone(2, 0.05))
    expect(bed).toHaveLength(0)
  })

  it('still ends a real turn on trailing silence', () => {
    const messages: Array<{ audio?: Float32Array; partial?: boolean }> = []
    feed(instantiate(messages), concat(modulated(700), new Float32Array(Math.round(0.8 * SR))))
    const finals = messages.filter((message) => message.partial === false && message.audio)
    expect(finals).toHaveLength(1)
    expect(finals[0]?.audio?.length).toBeGreaterThan(0)
  })
})

function instantiate(messages: Array<{ audio?: Float32Array; partial?: boolean }>): {
  process: (inputs: Float32Array[][]) => boolean
} {
  const registration: { ctor?: new () => { process: (inputs: Float32Array[][]) => boolean } } = {}
  class FakeProcessor {
    port = {
      onmessage: null,
      postMessage: (message: { audio?: Float32Array; partial?: boolean }): void => void messages.push(message)
    }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WHISPER_WORKLET_SRC)(
    FakeProcessor,
    (_name: string, cls: new () => { process: (inputs: Float32Array[][]) => boolean }): void =>
      void (registration.ctor = cls),
    SR
  )
  if (!registration.ctor) throw new Error('worklet source registered no processor')
  return new registration.ctor()
}

function modulated(ms: number): Float32Array {
  const n = Math.round((ms / 1000) * SR)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const amp = Math.floor(i / 800) % 2 === 0 ? 0.1 : 0.01
    out[i] = amp * Math.sin((2 * Math.PI * 440 * i) / SR)
  }
  return out
}

function tone(sec: number, amp: number): Float32Array {
  const n = Math.round(sec * SR)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * 440 * i) / SR)
  return out
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function feed(worklet: { process: (inputs: Float32Array[][]) => boolean }, signal: Float32Array): void {
  for (let offset = 0; offset + FRAME <= signal.length; offset += FRAME) {
    worklet.process([[signal.subarray(offset, offset + FRAME)]])
  }
}

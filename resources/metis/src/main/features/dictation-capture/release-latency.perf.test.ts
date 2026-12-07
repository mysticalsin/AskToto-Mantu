/**
 * Release-to-text latency of a standalone dictation, with the real recognizer. Skipped unless pointed at a model and a
 * 16 kHz mono 16-bit WAV (METIS_PERF_MODEL_DIR, METIS_PERF_WAV): it exists to put numbers on the claim that the first
 * dictation after launch does not wait for the model to load. It drives the real capture host with a stand-in HUD that
 * streams the clip as 64 ms frames, and the real host recognizer in this process (no Electron, no microphone).
 *
 * Measured: from `end()` (the key came up) to the transcript reaching the sink.
 */
import { EventEmitter } from 'node:events'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import { attachParakeetHost, type ParakeetHostPort } from '../../parakeet-asr-host'
import { createDictationCaptureHost, type HudPort } from './capture-host'
import { createModelWarmer } from './model-warmer'

const MODEL = process.env.METIS_PERF_MODEL_DIR
const WAV = process.env.METIS_PERF_WAV
const FRAME = 1024

class HostPort extends EventEmitter implements ParakeetHostPort {
  readonly #waiting = new Map<string, (message: Record<string, unknown>) => void>()
  postMessage(message: Record<string, unknown>): void {
    this.#waiting.get(String(message.id))?.(message)
  }
  start(): void {}
  request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `r${Math.random().toString(36).slice(2)}`
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve)
      this.emit('message', { data: { ...body, id } })
    })
  }
}

function readClip(path: string): Float32Array {
  const wav = readFileSync(path)
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) >> 1)
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < out.length; i++) out[i] = (pcm[i] as number) / 32768
  return out
}

function makeRig(clip: Float32Array, warmOn: boolean) {
  const files = {
    encoder: join(MODEL as string, 'encoder.int8.onnx'),
    decoder: join(MODEL as string, 'decoder.int8.onnx'),
    joiner: join(MODEL as string, 'joiner.int8.onnx'),
    tokens: join(MODEL as string, 'tokens.txt')
  }
  const port = new HostPort()
  attachParakeetHost(port)
  const transcribe = async (samples: Float32Array): Promise<string> =>
    String((await port.request({ type: 'transcribe', files, pcm: new Float32Array(samples).buffer })).text ?? '')
  const warmer = createModelWarmer({
    ready: async () => true,
    warmup: async () => void (await port.request({ type: 'warmup', files })),
    now: Date.now
  })
  let listener: ((event: DictationHudEvent) => void) | null = null
  const frames = Math.ceil(clip.length / FRAME)
  const hud: HudPort = {
    ready: () => true,
    send(command: DictationHudCommand) {
      if (command.type === 'open') {
        queueMicrotask(() => {
          listener?.({ type: 'opened', turnId: command.turnId, warm: false })
          for (let i = 0; i < frames; i++) {
            listener?.({ type: 'frame', turnId: command.turnId, sequence: i, samples: clip.slice(i * FRAME, (i + 1) * FRAME) })
          }
        })
      }
      if (command.type === 'seal') queueMicrotask(() => listener?.({ type: 'sealed', turnId: command.turnId, frameCount: frames }))
    },
    show: () => undefined,
    hide: () => undefined,
    onEvent: (l) => {
      listener = l
      return () => undefined
    },
    dispose: () => undefined
  }
  let resolveText: ((text: string) => void) | null = null
  const host = createDictationCaptureHost({
    hud,
    transcribe,
    micAccess: async () => 'granted',
    micGranted: () => true,
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: Date.now,
    warm: warmOn ? () => warmer.warm() : undefined
  })
  host.attach({
    capturing: () => undefined,
    failed: () => undefined,
    transcript: (_id, text) => resolveText?.(text),
    nothing: () => resolveText?.(''),
    abandon: () => undefined
  })
  let turn = 0
  /** Key down (arm), the person speaks for `speakMs`, key up: the time from key up to the text. */
  return async (speakMs: number): Promise<{ ms: number; text: string }> => {
    const id = `t${++turn}`
    host.arm?.()
    host.begin({ turnId: id, maxMs: 15_000 })
    await new Promise((r) => setTimeout(r, speakMs))
    const done = new Promise<string>((resolve) => (resolveText = resolve))
    const t0 = performance.now()
    host.end({ turnId: id, cancelled: false })
    const text = await done
    return { ms: performance.now() - t0, text }
  }
}

describe.skipIf(!MODEL || !WAV)('release to text, real recognizer', () => {
  it('reports first-dictation latency without and with the key-down warm-up, and the steady state', async () => {
    const clip = readClip(WAV as string)
    const without = makeRig(clip, false)
    const first = await without(1_000)
    const steady: number[] = []
    for (let i = 0; i < 3; i++) steady.push((await without(0)).ms)
    const withWarm = makeRig(clip, true)
    const warmFirst = await withWarm(1_000)
    const line = JSON.stringify({
          clipSec: Math.round((clip.length / 16_000) * 10) / 10,
          firstWithoutWarmMs: Math.round(first.ms),
          firstWithKeyDownWarmMs: Math.round(warmFirst.ms),
          steadyMs: steady.map(Math.round),
          text: warmFirst.text
        })
    if (process.env.METIS_PERF_OUT) appendFileSync(process.env.METIS_PERF_OUT, line + '\n')
    expect(warmFirst.text.length).toBeGreaterThan(5)
  }, 180_000)
})

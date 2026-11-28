/**
 * Dictation cells for the speech hop harness. Warm repeats of every clip run before any cold recognizer.
 */
import { performance } from 'node:perf_hooks'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import { createDictationCaptureHost, type HudPort } from '../../../src/main/features/dictation-capture/capture-host'
import { createModelWarmer } from '../../../src/main/features/dictation-capture/model-warmer'

const SAMPLE_RATE = 16_000

export const DICTATION_CLIP_NAMES = ['dictation-2s.wav', 'dictation-5s.wav', 'dictation-12s.wav'] as const

export interface DictationModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

export interface DictationMeasurePort {
  request(body: Record<string, unknown>): Promise<Record<string, unknown>>
}

export interface DictationMeasureCell {
  thermal: 'warm' | 'cold'
  clip: (typeof DICTATION_CLIP_NAMES)[number]
  concurrent: boolean
  repeat: number
}

export interface DictationMeasureResult {
  text: string
  releaseMs: number
  downMs: number
  hostCpuMs: number
  cpuMs: number
  live: Promise<Record<string, unknown>> | null
}

export function requireDictationFixtures(present: readonly string[]): void {
  for (const name of DICTATION_CLIP_NAMES) {
    if (!present.includes(name)) throw new Error(`missing fixture ${name}`)
  }
}

/** Thermal, then clip, then concurrent, then repeat. Every warm cell precedes the first cold cell. */
export function dictationMeasurePlan(repeats: number): DictationMeasureCell[] {
  const count = Math.max(0, Math.floor(Number.isFinite(repeats) ? repeats : 0))
  const plan: DictationMeasureCell[] = []
  for (const thermal of ['warm', 'cold'] as const) {
    for (const clip of DICTATION_CLIP_NAMES) {
      for (const concurrent of [false, true]) {
        for (let repeat = 1; repeat <= count; repeat++) {
          plan.push({ thermal, clip, concurrent, repeat })
        }
      }
    }
  }
  return plan
}

export function makeDictation(
  port: DictationMeasurePort,
  files: DictationModelFiles,
  clip: Float32Array,
  warmOn: boolean
): (holdMs: number, measure: boolean, concurrent?: boolean) => Promise<DictationMeasureResult> {
  const cpuBox = { hostCpuMs: 0 }
  let queueLive = false
  const lane: { live: Promise<Record<string, unknown>> | null } = { live: null }
  const transcribe = async (samples: Float32Array): Promise<string> => {
    const cpu0 = process.cpuUsage()
    if (queueLive) {
      const liveSamples = Math.min(samples.length, SAMPLE_RATE * 2)
      const livePcm = new Float32Array(samples.subarray(0, liveSamples)).buffer
      lane.live = port.request({ type: 'transcribe', files, pcm: livePcm })
    }
    const response = await port.request({
      type: 'transcribe',
      files,
      pcm: new Float32Array(samples).buffer,
      priority: 'dictation'
    })
    const cpu = process.cpuUsage(cpu0)
    cpuBox.hostCpuMs = (cpu.user + cpu.system) / 1000
    if (response.type === 'error') throw new Error(String(response.message))
    return String(response.text ?? '')
  }
  const warmer = createModelWarmer({
    ready: async () => true,
    warmup: async () => void (await port.request({ type: 'warmup', files })),
    now: Date.now
  })
  let listener: ((event: DictationHudEvent) => void) | null = null
  const frame = 1024
  const frames = Math.ceil(clip.length / frame)
  const hud: HudPort = {
    ready: () => true,
    send(command: DictationHudCommand) {
      if (command.type === 'open') {
        queueMicrotask(() => {
          listener?.({ type: 'opened', turnId: command.turnId, warm: false })
          for (let i = 0; i < frames; i++) {
            listener?.({
              type: 'frame',
              turnId: command.turnId,
              sequence: i,
              samples: clip.slice(i * frame, (i + 1) * frame)
            })
          }
        })
      }
      if (command.type === 'seal') {
        queueMicrotask(() => listener?.({ type: 'sealed', turnId: command.turnId, frameCount: frames }))
      }
    },
    show: () => undefined,
    hide: () => undefined,
    onEvent: (next) => {
      listener = next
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
    failed: () => resolveText?.(''),
    transcript: (_id, text) => resolveText?.(text),
    nothing: () => resolveText?.(''),
    abandon: () => undefined
  })
  let turn = 0
  return async (holdMs, measure, concurrent = false): Promise<DictationMeasureResult> => {
    queueLive = concurrent
    lane.live = null
    const id = `d${++turn}`
    host.begin?.({ turnId: id, maxMs: 15_000 })
    const down = performance.now()
    if (holdMs > 0) await new Promise((resolveWait) => setTimeout(resolveWait, holdMs))
    const up = performance.now()
    const cpu0 = process.cpuUsage()
    const done = new Promise<string>((resolveWait) => {
      resolveText = resolveWait
    })
    host.end?.({ turnId: id, cancelled: false })
    const text = await done
    const cpu = process.cpuUsage(cpu0)
    const result: DictationMeasureResult = {
      text: measure ? text : '',
      releaseMs: performance.now() - up,
      downMs: performance.now() - down,
      hostCpuMs: cpuBox.hostCpuMs,
      cpuMs: (cpu.user + cpu.system) / 1000,
      live: lane.live
    }
    return result
  }
}
